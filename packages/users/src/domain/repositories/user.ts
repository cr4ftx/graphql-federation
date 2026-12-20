import type { User } from "src/domain/entities/user";

export abstract class UserRepository {
  abstract findPage(page: { limit: number }): Promise<User[]>;
  abstract findById(id: string): Promise<User | null>;
}
