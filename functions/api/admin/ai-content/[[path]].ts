import { handleAIContent } from "../../../_shared/ai-content-api";
import type { AIContentEnv } from "../../../_shared/ai-content";
export const onRequest: PagesFunction<AIContentEnv> = ({ request, env }) =>
  handleAIContent(request, env);
