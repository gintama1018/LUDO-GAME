import { SAFE_GLOBAL_TILES } from '@ludo/engine';
import { ROUTES, THEME_TOKENS } from '@ludo/shared';

export const WEB_SCAFFOLD_INFO = {
  app: 'ludo-thunder-web',
  homeRoute: ROUTES.HOME,
  primaryColor: THEME_TOKENS.colors.neonViolet,
  safeTileCount: SAFE_GLOBAL_TILES.size,
} as const;
