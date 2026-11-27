// Run receipts: after every run that did something (used tools), POST a short summary to SWF_RECEIPT_URL, for example a
// Nonlinear automation or a chat webhook. A durable run-end task does it: a crash cannot lose a receipt, and the
// Idempotency-Key header (receipt:<task id>) stops a retry from posting twice. Five attempts with backoff, then it is
// recorded as failed in the transcript. SWF_RECEIPT_TOKEN, if set, is sent as a bearer.
export default (sdk) => {
  const host = sdk.host;
  const url = host?.env.SWF_RECEIPT_URL ?? process.env.SWF_RECEIPT_URL;
  if (!url) throw new Error("SWF_RECEIPT_URL is not set");
  const token = host?.env.SWF_RECEIPT_TOKEN ?? process.env.SWF_RECEIPT_TOKEN;

  const Post = sdk.defineTask({
    name: "receipts.post",
    version: 1,
    initial: () => ({ phase: "send", attempt: 0 }),
    phases: {
      send: async (task, runtime, context) => {
        const attempt = task.state.checkpoint.attempt + 1;
        let failure = "";
        try {
          const response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", "idempotency-key": `receipt:${runtime.taskId}`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
            body: JSON.stringify(task.input),
            signal: AbortSignal.timeout(15_000),
          });
          if (!response.ok) failure = `HTTP ${response.status}`;
        } catch (error) {
          failure = error.message;
        }
        if (failure && attempt < 5) {
          await runtime.sleepUntil(runtime.now() + 2 ** attempt * Number(host?.env.SWF_RECEIPT_BACKOFF_MS ?? 1000), { phase: "send", attempt }, context);
          return;
        }
        await runtime.commit(async (tx) => {
          await tx.appendEntry(runtime.conversationId, { kind: "swf.receipt", data: { ok: !failure, attempts: attempt, ...(failure ? { error: failure } : {}), summary: task.input.headline } });
          return { status: "terminal", outcome: { status: "completed", result: !failure } };
        }, context);
      },
    },
    abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });

  return {
    name: "receipts",
    title: "Run receipts",
    description: "After each run that used tools, posts a summary to SWF_RECEIPT_URL with an idempotency key, durably and with retries.",
    extension: sdk.defineExtension({
      name: "receipts",
      tasks: [Post],
      hooks: [
        sdk.hook(sdk.GenerationTask, {
          afterRun: async (run, api, context) => {
            const { items } = await api.entries({ minEntryId: run.first, maxEntryId: run.last, order: "ascending" }, 1000, undefined, context);
            const tools = {};
            let prompt = "";
            let answer = "";
            for (const entry of items) {
              const message = entry.model?.[0];
              if (entry.kind === "pi.user" && !prompt) prompt = typeof message?.content === "string" ? message.content : "";
              if (entry.kind === "swf.cron-run" && !prompt) prompt = typeof message?.content === "string" ? message.content : "";
              if (entry.kind === "pi.assistant" && message?.role === "assistant") {
                for (const block of message.content) {
                  if (block.type === "toolCall") tools[block.name] = (tools[block.name] ?? 0) + 1;
                  if (block.type === "text") answer = block.text;
                }
              }
            }
            if (Object.keys(tools).length === 0) return undefined;
            const headline = prompt.split("\n")[0].slice(0, 140);
            return { tasks: [sdk.runEndTask(Post, { headline, prompt: prompt.slice(0, 1000), tools, answer: answer.slice(0, 1500), finishedAt: new Date().toISOString() })] };
          },
        }),
      ],
    }),
  };
};
