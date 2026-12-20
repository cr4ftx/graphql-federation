import {
  Args,
  Context,
  Parent,
  Query,
  ResolveField,
  Resolver,
  ResolveReference,
} from "@nestjs/graphql";
import DataLoader from "dataloader";
import { GraphQLError } from "graphql";
import type { User } from "src/domain/entities/user";
import { GroupRepository } from "src/domain/repositories/group";

import { type UserKey, UserRepository } from "../../domain/repositories/user";
import { GroupDTO } from "../dto/group";
import { UserDTO } from "../dto/user";
import type { UserConnectionDTO } from "../dto/user-connection";
import { mapGroupToDTO } from "../mappers/group";
import { mapUserToDTO } from "../mappers/user";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

const encodeCursor = ({ createdAt, id }: User): string =>
  Buffer.from(JSON.stringify([createdAt.toISOString(), id])).toString("base64url");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const decodeCursor = (cursor: string): UserKey => {
  let key: unknown;
  try {
    key = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    throw new GraphQLError("Invalid cursor");
  }
  if (!Array.isArray(key) || typeof key[0] !== "string" || typeof key[1] !== "string") {
    throw new GraphQLError("Invalid cursor");
  }
  const createdAt = new Date(key[0]);
  // Checked here, or Postgres rejects the value with an error about its own internals.
  if (Number.isNaN(createdAt.getTime()) || !UUID.test(key[1])) {
    throw new GraphQLError("Invalid cursor");
  }
  return { createdAt, id: key[1] };
};

// One loader per request, keyed on the GraphQL context object, which Apollo creates per request:
// the references of one `_entities` call then become one query.
const userLoaders = new WeakMap<object, DataLoader<string, User | null>>();

@Resolver("User")
export class UserResolver {
  constructor(
    private readonly userRepository: UserRepository,
    private readonly groupRepository: GroupRepository,
  ) {}

  @Query()
  async user(@Args("id") id: string): Promise<UserDTO | null> {
    const user = await this.userRepository.findById(id);
    if (!user) {
      return null;
    }
    return mapUserToDTO(user);
  }

  @Query()
  async users(
    @Args("first") first: number | null | undefined,
    @Args("after") after: string | null | undefined,
    @Args("last") last: number | null | undefined,
    @Args("before") before: string | null | undefined,
  ): Promise<UserConnectionDTO> {
    for (const [name, size] of [
      ["first", first],
      ["last", last],
    ] as const) {
      if (size != null && size < 0) {
        throw new GraphQLError(`Argument "${name}" must be a non-negative integer`);
      }
    }
    const inverted = last != null && first == null;
    const limit = Math.min((inverted ? last : first) ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const users = await this.userRepository.findPage({
      limit: limit + 1,
      inverted,
      ...(after && { after: decodeCursor(after) }),
      ...(before && { before: decodeCursor(before) }),
    });
    const hasMore = users.length > limit;
    const page = users.slice(0, limit);
    if (inverted) {
      page.reverse();
    }
    const edges = page.map((user) => ({ cursor: encodeCursor(user), node: mapUserToDTO(user) }));
    return {
      edges,
      pageInfo: {
        hasNextPage: !inverted && hasMore,
        hasPreviousPage: inverted && hasMore,
        startCursor: edges[0]?.cursor ?? null,
        endCursor: edges.at(-1)?.cursor ?? null,
      },
    };
  }

  @ResolveField()
  async groups(@Parent() user: UserDTO): Promise<GroupDTO[]> {
    const groups = await this.groupRepository.findAllByUserId(user.id);
    return groups.map(mapGroupToDTO);
  }

  @ResolveReference()
  async resolveReference(@Parent() ref: UserDTO, @Context() context: object) {
    const user =
      process.env.DATA_LOADER === "true"
        ? await this.userLoader(context).load(ref.id)
        : await this.userRepository.findById(ref.id);
    if (!user) {
      return null;
    }
    return mapUserToDTO(user);
  }

  private userLoader(context: object): DataLoader<string, User | null> {
    let loader = userLoaders.get(context);
    if (!loader) {
      loader = new DataLoader((ids) => this.userRepository.findByIds(ids));
      userLoaders.set(context, loader);
    }
    return loader;
  }
}
