import type { StoreManager } from './store.ts';
import {
  APP_MIME_TYPE,
  APP_RESOURCE_URI,
  TOOL_DEFINITIONS,
  errResult,
  type ToolCallResult,
  type ToolDef,
} from './tools/definitions.ts';
import { handleModelToolCall } from './tools/model-handlers.ts';
import { handleAppToolCall } from './tools/app-handlers.ts';

export { APP_MIME_TYPE, APP_RESOURCE_URI, TOOL_DEFINITIONS, type ToolCallResult, type ToolDef };

export async function handleToolCall(
  store: StoreManager,
  name: string,
  args: Record<string, unknown> = {}
): Promise<ToolCallResult> {
  try {
    const modelRes = handleModelToolCall(store, name, args);
    if (modelRes) return modelRes;

    const appRes = await handleAppToolCall(store, name, args);
    if (appRes) return appRes;

    return errResult(`未知工具: ${name}`);
  } catch (err) {
    return errResult(err instanceof Error ? err.message : String(err));
  }
}
