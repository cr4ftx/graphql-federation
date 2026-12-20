import type { User } from "src/domain/entities/user";

export type UserKey = Pick<User, "createdAt" | "id">;

export abstract class UserRepository {
  abstract findPage(page: { after?: UserKey; limit: number }): Promise<User[]>;
  abstract findById(id: string): Promise<User | null>;
}
