/** Every cache key lives here so writers and invalidators agree on names. */
export const cacheKeys = {
  user: (userId: string) => `cache:user:${userId}`,
  profile: (userId: string) => `cache:profile:${userId}`,
  userSearch: (query: string) => `cache:user-search:${query.toLowerCase()}`,
};

/** TTLs in seconds. */
export const cacheTtl = {
  user: 300,
  profile: 300,
  userSearch: 60,
};
