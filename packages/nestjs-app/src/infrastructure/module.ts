import { Module, type OnApplicationShutdown } from "@nestjs/common";

import { pool } from "./repositories/database";
import { GroupRepositoryProvider } from "./repositories/group/provider";
import { UserRepositoryProvider } from "./repositories/user/provider";

@Module({
  providers: [UserRepositoryProvider, GroupRepositoryProvider],
  exports: [UserRepositoryProvider, GroupRepositoryProvider],
})
export class InfrastructureModule implements OnApplicationShutdown {
  async onApplicationShutdown() {
    await pool.end();
  }
}
