/** CP30.2-B: catálogo temporal operacional compartilhado com os seis períodos canônicos. */
export const SUPERSETE_FILTER_KEYS = ['1y', '3y', '5y', '7y', '9y', 'all'] as const;
export type SuperSeteFilterKey = typeof SUPERSETE_FILTER_KEYS[number];
