import type { AiProviderKind } from './ai';
export type Scene = 'daily' | 'weekly' | 'monthly' | 'goal' | 'browser' | 'global';
export interface ChatMessage {
  role: 'assistant' | 'user';
  content: string;
}
export interface ChatInput {
  scene: Scene;
  contextKey: string;
  contextTitle: string;
  contextBody: string;
  messages: ChatMessage[];
}
export interface ArticleInput {
  url: string;
  title: string;
  excerpt: string;
  tags?: string[];
}
interface Route {
  providerUsed: AiProviderKind;
  modelUsed: string;
}
export interface ArticleResult extends Route {
  summaryPoints: string[];
  suggestedTags: string[];
}
export interface ChatResult extends Route {
  reply: string;
  fallbackUsed: boolean;
}
export interface ApplyInput {
  kind: 'daily' | 'weekly' | 'monthly';
  period: string;
  content: string;
  expectedSha256?: string | null;
  expectedDocumentId?: string | null;
  expectedRevisionId?: number | null;
}
