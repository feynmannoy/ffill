import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Isolated integration fixture: there is no model request or shell execution.
export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "bash", label: "Bash fixture", description: "Records approval without executing a command",
		parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } as never,
		async execute() { return { content: [{ type: "text", text: "FIXTURE_BASH_RAN" }], details: {} }; },
	});
	let count = 0;
	pi.registerProvider("pis-fixture", {
		api: "fixture", baseUrl: "https://invalid.invalid", apiKey: "fixture",
		models: [{ id: "deterministic", name: "Fixture", reasoning: false, input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 4096 }],
		streamSimple(model, context) {
			const call = context.messages.at(-1)?.role === "user";
			const message = {
				role: "assistant" as const, api: model.api, provider: model.provider, model: model.id,
				content: call ? [{ type: "toolCall" as const, name: "bash", id: `fixture-${++count}`,
					arguments: { command: "git push origin main" } }] : [{ type: "text" as const, text: "FIXTURE_DONE" }],
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: call ? "toolUse" as const : "stop" as const, timestamp: Date.now(),
			};
			const stream = createAssistantMessageEventStream();
			stream.push({ type: "done", reason: message.stopReason, message });
			stream.end();
			return stream;
		},
	});
}
