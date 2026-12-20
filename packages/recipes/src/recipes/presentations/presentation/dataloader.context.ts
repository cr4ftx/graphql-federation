import { AsyncLocalStorage } from "async_hooks";

import DataLoader from "dataloader";

import type { Recipe } from "../domain/recipe.js";
import { type PageArgs, recipeRepository } from "../repository/recipe.repository.js";

type FirstPage = Pick<PageArgs, "limit" | "inverted">;

interface DataLoaderContext {
  // One loader per page shape: DataLoader only batches keys given to the same loader, and one
  // query takes one limit and direction.
  firstPageLoaders: Map<string, DataLoader<string, Recipe[]>>;
}

const asyncLocalStorage = new AsyncLocalStorage<DataLoaderContext>();

const createDataLoaderContext = (): DataLoaderContext => ({
  firstPageLoaders: new Map(),
});

export const getDataLoaderContext = (): DataLoaderContext => {
  const context = asyncLocalStorage.getStore();
  if (!context) {
    throw new Error(
      "DataLoader context not available. Make sure to run within runWithDataLoaderContext.",
    );
  }
  return context;
};

export const runWithDataLoaderContext = <T>(fn: () => T): T => {
  const context = createDataLoaderContext();
  return asyncLocalStorage.run(context, fn);
};

export const getFirstPageLoader = (page: FirstPage): DataLoader<string, Recipe[]> => {
  const loaders = getDataLoaderContext().firstPageLoaders;
  const key = `${page.limit}:${page.inverted}`;
  let loader = loaders.get(key);
  if (!loader) {
    loader = new DataLoader(async (userIds) => {
      const recipes = await recipeRepository.findFirstPagesByUserIds(userIds, page);
      return userIds.map((userId) => recipes.filter((recipe) => recipe.userId === userId));
    });
    loaders.set(key, loader);
  }
  return loader;
};
