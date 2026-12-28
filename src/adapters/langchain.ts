import { instrumentAnthropic } from "./anthropic.js";
import { instrumentOpenAI } from "./openai.js";
import { instrumentService, type ServiceName } from "./services.js";
import type { AdapterHost, WrapOptions } from "./types.js";
import { obj, onCall, str, type Obj } from "./watching.js";

/**
 * LangChain's models for OpenAI and Anthropic (@langchain/openai, @langchain/anthropic). They call the official clients,
 * but make them at the first call and keep them to themselves. So each client is watched when the model gets it, and
 * everything known about OpenAI's and Anthropic's own clients holds here too.
 */

export interface LangChainOptions extends WrapOptions {
  /** For `ChatOpenAI` pointed at another service with `baseURL`: that service's id, as for `wrap`. */
  service?: ServiceName;
}

/** Whose models are watched already. */
const WATCHED = new WeakMap<object, AdapterHost>();

/** Runs `then` on what `holder[name]` is, and on whatever it becomes. */
function onSet(holder: Obj, name: string, then: (client: unknown) => void): void {
  let value = holder[name];
  const quiet = () => {
    try {
      if (value) then(value);
    } catch {
      // Observation must never affect the application.
    }
  };
  quiet();
  Object.defineProperty(holder, name, {
    configurable: true, enumerable: true,
    get: () => value,
    set(next: unknown) {
      value = next;
      quiet();
    },
  });
}

const kindOf = (model: Obj): string | undefined => {
  const lc = (model.constructor as { lc_name?: unknown } | undefined)?.lc_name;
  try {
    return typeof lc === "function" ? str(lc.call(model.constructor)) : undefined;
  } catch {
    return undefined;
  }
};

export function instrumentLangChain(given: unknown, host: AdapterHost, opts: LangChainOptions): boolean {
  const model = obj(given);
  // Other packages build on ChatOpenAI for services of their own, and have another name here.
  const kind = kindOf(model);
  const [anthropic, chat] = [kind === "ChatAnthropic", kind === "ChatOpenAI" || kind === "AzureChatOpenAI"];
  const embeddings = !anthropic && !chat && typeof model.embedQuery === "function" && "clientConfig" in model;
  if (!anthropic && !chat && !embeddings) return false;
  const owner = WATCHED.get(model);
  if (owner) {
    if (owner !== host) host.alreadyWrapped();
    return true;
  }
  WATCHED.set(model, host);

  if (anthropic) {
    if (typeof model.createClient !== "function") return false;
    const watchClient = (client: unknown) => void (instrumentAnthropic(client, host, opts) || host.notFollowed("ChatAnthropic"));
    for (const c of [model.batchClient, model.streamingClient]) if (c) watchClient(c);
    onCall(model, "createClient", host, watchClient);
  } else {
    const watchClient = (client: unknown) => void ((opts.service ? instrumentService(opts.service, client, host) : instrumentOpenAI(client, host, opts)) || host.notFollowed(kind ?? "embeddings"));
    // ChatOpenAI hands each call to one of two models inside it, for OpenAI's two ways to be called.
    for (const m of [model, model.completions, model.responses]) if (m && typeof m === "object") onSet(m as Obj, "client", watchClient);
  }
  // bindTools(), withStructuredOutput() and agents go on with a new model made here.
  onCall(model, "withConfig", host, (copy) => void instrumentLangChain(copy, host, opts));
  return true;
}
