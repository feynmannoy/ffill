import { CustomEditor, type ExtensionAPI, type KeybindingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";

const GUTTER_WIDTH = 2;

export class PromptEditor extends CustomEditor {
	private readonly getTheme: () => Pick<Theme, "fg">;

	constructor(tui: TUI, theme: EditorTheme, keybindings: KeybindingsManager, getTheme: () => Pick<Theme, "fg">) {
		super(tui, theme, keybindings, { paddingX: GUTTER_WIDTH, embedWorkingStatus: true });
		this.getTheme = getTheme;
	}

	override setPaddingX(padding: number): void {
		super.setPaddingX(Math.max(GUTTER_WIDTH, padding));
	}

	override render(width: number): string[] {
		const lines = super.render(width);
		// Replace only native padding: cursor cells, wrapping and mouse hit areas stay aligned.
		if (width < GUTTER_WIDTH * 2 + 1 || !lines[1]?.startsWith("  ")) return lines;
		const result = [...lines];
		result[1] = `${this.getTheme().fg("muted", ">")} ${lines[1].slice(GUTTER_WIDTH)}`;
		return result;
	}
}

export function registerPromptEditor(pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || ctx.ui.getEditorComponent()) return;
		ctx.ui.setEditorComponent((tui, theme, keys) => new PromptEditor(tui, theme, keys, () => ctx.ui.theme));
	});
}
