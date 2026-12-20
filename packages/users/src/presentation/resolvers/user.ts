import { Args, Parent, Query, ResolveField, Resolver, ResolveReference } from "@nestjs/graphql";
import type { User } from "src/domain/entities/user";
import { GroupRepository } from "src/domain/repositories/group";

import { type UserKey, UserRepository } from "../../domain/repositories/user";
import type { ConnectionDTO } from "../dto/connection";
import { GroupDTO } from "../dto/group";
import { UserDTO } from "../dto/user";
import { mapGroupToDTO } from "../mappers/group";
import { mapUserToDTO } from "../mappers/user";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

const encodeCursor = ({ createdAt, id }: User): string =>
  Buffer.from(JSON.stringify([createdAt.toISOString(), id])).toString("base64url");

const decodeCursor = (cursor: string): UserKey => {
  const [createdAt, id] = JSON.parse(Buffer.from(cursor, "base64url").toString());
  return { createdAt: new Date(createdAt), id };
};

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
  ): Promise<ConnectionDTO<UserDTO>> {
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
  async resolveReference(ref: UserDTO) {
    const user = await this.userRepository.findById(ref.id);
    if (!user) {
      return null;
    }
    return mapUserToDTO(user);
  }
}
