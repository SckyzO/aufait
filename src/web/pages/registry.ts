import { Bot, FolderGit2, Inbox, LayoutDashboard, Settings, type LucideIcon } from 'lucide-react';
import type { Key } from '../i18n/index.ts';

type Page = { id: string; path: string; icon: LucideIcon; title: Key };

/** In the order of the sidebar. */
export const PAGES: Page[] = [
  { id: 'overview', path: '/overview', icon: LayoutDashboard, title: 'overview.title' },
  { id: 'inbox', path: '/inbox', icon: Inbox, title: 'inbox.title' },
  { id: 'repos', path: '/repos', icon: FolderGit2, title: 'repos.title' },
  { id: 'bots', path: '/bots', icon: Bot, title: 'bots.title' },
  { id: 'settings', path: '/settings', icon: Settings, title: 'settings.title' },
];
