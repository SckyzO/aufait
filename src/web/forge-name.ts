const FORGES: Record<string, string> = { github: 'GitHub' };

/** As the forge writes its own name. */
export const forgeName = (kind: string): string => FORGES[kind] ?? kind;
