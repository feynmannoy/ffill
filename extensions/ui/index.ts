import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerPromptEditor } from "./editor.ts";
import { registerFooter } from "./footer.ts";
import { registerStepFrames } from "./step-frames.ts";

export default function (pi: ExtensionAPI) {
	registerStepFrames(pi);
	registerFooter(pi);
	registerPromptEditor(pi);
}
