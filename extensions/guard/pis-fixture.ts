import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const compoundCommand = "git reset --hard HEAD && printf '%s' later";

// Isolated integration fixture: there is no model request or shell execution.
export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "bash", label: "Bash fixture", description: "Records approval without executing a command",
		parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } as never,
		async execute() { return { content: [{ type: "text", text: "FIXTURE_BASH_RAN" }], details: {} }; },
	});
	pi.registerTool({
		name: "mcp__fixture__change", label: "MCP fixture", description: "Records approval without making changes",
		annotations: { destructiveHint: true }, parameters: { type: "object", properties: {} } as never,
		async execute() { return { content: [{ type: "text", text: "FIXTURE_MCP_RAN" }], details: {} }; },
	});
	let count = 0;
	pi.registerProvider("pis-fixture", {
		api: "fixture", baseUrl: "https://invalid.invalid", apiKey: "fixture",
		models: [{ id: "deterministic", name: "Fixture", reasoning: false, input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 4096 }],
		streamSimple(model, context) {
			const last = context.messages.at(-1);
			const call = last?.role === "user";
			const prompt = !call ? "" : typeof last.content === "string" ? last.content : last.content.find(block => block.type === "text")?.text;
			const tool = prompt === "approve-mcp-from-web"
				? { name: "mcp__fixture__change", arguments: {} }
				: { name: "bash", arguments: { command: prompt === "approve-compound-from-web" ? compoundCommand : "git push origin main" } };
			const message = {
				role: "assistant" as const, api: model.api, provider: model.provider, model: model.id,
				content: call ? [{ type: "toolCall" as const, id: `fixture-${++count}`, ...tool }] : [{ type: "text" as const, text: "FIXTURE_DONE" }],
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
