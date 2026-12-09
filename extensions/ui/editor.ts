import { CustomEditor, type ExtensionAPI, type KeybindingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import { type EditorTheme, type TUI, rgbColor, styleText } from "@earendil-works/pi-tui";

const GUTTER_WIDTH = 2;
/** 输入框边框：蓝色。dark/light 两种主题各一支，和状态行一样按 appearance 选。 */
const INPUT_BORDER = {
	dark: rgbColor(122, 168, 224),
	light: rgbColor(52, 104, 168),
} as const;

export class PromptEditor extends CustomEditor {
	private readonly getTheme: () => Pick<Theme, "fg" | "appearance">;

	constructor(
		tui: TUI,
		theme: EditorTheme,
		keybindings: KeybindingsManager,
		getTheme: () => Pick<Theme, "fg" | "appearance">,
	) {
		super(tui, theme, keybindings, { paddingX: GUTTER_WIDTH, embedWorkingStatus: true });
		this.getTheme = getTheme;
		// 只换颜色，不动框形：圆角、padding、内嵌的 working 状态文本都走原生逻辑。
		// Pi 会在推理档位/模型变化时重设 borderColor（getThinkingBorderColor），
		// 所以这里定义成只读访问器：写入被忽略，输入框始终是同一支蓝色。
		const paint = (text: string) =>
			styleText(text, { fg: INPUT_BORDER[this.getTheme().appearance ?? "dark"] }, "truecolor");
		Object.defineProperty(this, "borderColor", {
			get: () => paint,
			set: () => {},
			configurable: true,
		});
	}

	override setPaddingX(padding: number): void {
		super.setPaddingX(Math.max(GUTTER_WIDTH, padding));
	}

	override render(width: number): string[] {
		const lines = super.render(width);
		// Replace only native padding: cursor cells, wrapping and mouse hit areas stay aligned.
		if (width < GUTTER_WIDTH * 2 + 1 || !lines[1]?.startsWith("  ")) return lines;
		const result = [...lines];
		const prompt = styleText(">", { fg: INPUT_BORDER[this.getTheme().appearance ?? "dark"] }, "truecolor");
		result[1] = `${prompt} ${lines[1].slice(GUTTER_WIDTH)}`;
		return result;
	}
}

export function registerPromptEditor(pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || ctx.ui.getEditorComponent()) return;
		ctx.ui.setEditorComponent((tui, theme, keys) => new PromptEditor(tui, theme, keys, () => ctx.ui.theme));
	});
}
