import type { User } from "src/domain/entities/user";

export type UserKey = Pick<User, "createdAt" | "id">;

// Keyset page over (created_at, id). `inverted` reads backwards from `before`, as Relay's
// `last` needs; rows then come newest first and the caller reverses them.
export type UserPage = {
  after?: UserKey;
  before?: UserKey;
  limit: number;
  inverted: boolean;
};

export abstract class UserRepository {
  abstract findPage(page: UserPage): Promise<User[]>;
  abstract findById(id: string): Promise<User | null>;
}
