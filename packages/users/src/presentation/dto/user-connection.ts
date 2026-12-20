import type { UserDTO } from "./user";

export type UserConnectionDTO = {
  edges: { cursor: string; node: UserDTO }[];
  pageInfo: {
    hasNextPage: boolean;
    hasPreviousPage: boolean;
    startCursor: string | null;
    endCursor: string | null;
  };
};
