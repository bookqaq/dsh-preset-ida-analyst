window.__ModuleLoader__.load({
	id: "@bookqaq/dsh-ida-analyst-preset",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let jsxRuntime = require("react/jsx-runtime");
		let primitives = require("@deepseek-ai/dsh-client-ui-primitives");

		//#region locales.js
		/** Dictionary namespace owned by this plugin. */
		const NS = "idaAnalystLoader";
		/** English copy. */
		const en = {
			title: "Settings",
			summary: "Commands for the IDA Assist MCP bridge and for opening files in IDA",
			description:
				"The IDA analyst preset starts the IDA Assist MCP bridge with this command line; saving restarts the connection inside the preset only. The IDA executable is what open_in_ida launches; leave it as auto to pick the newest IDA under /Applications or ~/Applications. Approve the client in IDA (Assist settings) after the very first connection.",
			launchCommand: "Bridge launch command",
			launchCommandHint:
				"The executable followed by its arguments, separated by spaces; quote an argument that contains spaces. Clearing the field restores the default.",
			launchPlaceholder: "/Users/you/.idapro/plugins/assist/bin/assist --mcp",
			invalidCommand: "Enter a command line with an executable and balanced quotes.",
			idaCommand: "IDA executable",
			idaCommandHint:
				"Absolute path to the IDA binary used to open files (for example /Applications/IDA Professional 9.5.app/Contents/MacOS/ida). Clearing the field or auto enables automatic discovery.",
			idaPlaceholder: "auto",
			invalidIda: "Enter a non-empty path, or clear the field for auto discovery.",
			overridden: "Overridden",
			reset: "Reset to default",
			unavailable: "This plugin is not loaded, so the commands cannot be configured right now.",
			readOnly: "This deployment stores settings read-only.",
			save: "Save",
			saving: "Saving…",
			saveFailed: "The Host did not accept these values; they were left for you to correct.",
		};
		/** Simplified Chinese copy. */
		const zh = {
			title: "设置",
			summary: "IDA Assist MCP 桥命令与用于打开文件的 IDA 可执行文件",
			description:
				"IDA 逆向分析预设用这条命令行启动 IDA Assist MCP 桥；保存后会重启连接，且只作用于本预设。IDA 可执行文件供 open_in_ida 打开目标时使用；保持 auto 将自动选择 /Applications 或 ~/Applications 下最新的 IDA。首次连接后需在 IDA 的 Assist 设置中批准该客户端。",
			launchCommand: "桥启动命令",
			launchCommandHint:
				"可执行文件及其参数，以空格分隔；参数本身含空格时请加引号。清空输入框可恢复默认值。",
			launchPlaceholder: "/Users/你/.idapro/plugins/assist/bin/assist --mcp",
			invalidCommand: "请填写包含可执行文件且引号成对的命令行。",
			idaCommand: "IDA 可执行文件",
			idaCommandHint:
				"open_in_ida 打开文件所用 IDA 二进制的绝对路径（例如 /Applications/IDA Professional 9.5.app/Contents/MacOS/ida）。清空或填 auto 表示自动发现。",
			idaPlaceholder: "auto",
			invalidIda: "请填写非空路径，或清空以使用自动发现。",
			overridden: "已覆盖",
			reset: "恢复默认",
			unavailable: "该插件当前未加载，暂时无法配置这些命令。",
			readOnly: "本部署的设置为只读。",
			save: "保存",
			saving: "保存中…",
			saveFailed: "本部署没有接受这些值，已保留供你修改。",
		};
		//#endregion

		//#region command.js
		/**
		 * Split a command line, mirroring the Host's parser so the form can refuse
		 * an unbalanced quote before it reaches the Host.
		 *
		 * @param {string} text - the command line to split.
		 * @returns {string[]} the tokens.
		 * @throws {Error} for an unterminated quote.
		 */
		function tokenizeCommandLine(text) {
			const tokens = [];
			let current = "";
			let quoted = null;
			let started = false;
			for (let index = 0; index < text.length; index++) {
				const character = text[index];
				if (quoted !== null) {
					if (character === quoted) {
						quoted = null;
						continue;
					}
					if (character === "\\" && quoted === '"' && index + 1 < text.length) current += text[++index];
					else current += character;
					continue;
				}
				if (character === "'" || character === '"') {
					quoted = character;
					started = true;
					continue;
				}
				if (character === "\\" && index + 1 < text.length) {
					current += text[++index];
					started = true;
					continue;
				}
				if (character === " " || character === "\t" || character === "\n" || character === "\r") {
					if (started) tokens.push(current);
					current = "";
					started = false;
					continue;
				}
				current += character;
				started = true;
			}
			if (quoted !== null) throw new Error("unterminated quote");
			if (started) tokens.push(current);
			return tokens;
		}
		/** The bridge command field: format stored text, refuse an unusable command line. */
		const launchCommandField = {
			field: "launchCommand",
			format: (value) => (typeof value === "string" ? value : ""),
			parse: (text) => {
				const trimmed = text.trim();
				if (trimmed === "") return { kind: "clear" };
				try {
					if (tokenizeCommandLine(trimmed).length === 0) return undefined;
				} catch {
					return undefined;
				}
				return { kind: "set", value: trimmed };
			},
		};
		/** The IDA executable field: any non-empty path, blank restores auto discovery. */
		const idaCommandField = {
			field: "idaCommand",
			format: (value) => (typeof value === "string" ? value : ""),
			parse: (text) => {
				const trimmed = text.trim();
				if (trimmed === "") return { kind: "clear" };
				return { kind: "set", value: trimmed };
			},
		};
		//#endregion

		//#region Settings.js
		/**
		 * The bundle's settings section: one collapsible block, collapsed by
		 * default, holding the two command inputs.
		 *
		 * @param props - the slot's owner props, locale reader, and injected form face.
		 * @returns the section, or null when the Plugins page asks for a summary.
		 */
		function LoaderSettings(props) {
			const { t } = props;
			const state = props.useLoaderSettings((value) => value);
			const [open, setOpen] = react.useState(false);
			const bodyId = react.useId();
			if (props.view === "summary") return t("summary");
			const disabled = !state.writable || state.saving;
			return jsxRuntime.jsxs("div", {
				"data-ida-analyst-settings": true,
				style: {
					display: "flex",
					flexDirection: "column",
					gap: "8px",
				},
				children: [
					jsxRuntime.jsxs("button", {
						type: "button",
						"aria-expanded": open,
						"aria-controls": bodyId,
						onClick: () => {
							setOpen(!open);
						},
						style: {
							display: "inline-flex",
							alignItems: "center",
							gap: "6px",
							padding: 0,
							border: 0,
							background: "transparent",
							color: "inherit",
							font: "inherit",
							fontSize: "14px",
							fontWeight: 500,
							lineHeight: "20px",
							textAlign: "left",
							cursor: "pointer",
						},
						children: [
							jsxRuntime.jsx(primitives.IconChevronDownOutlineRegular, {
								size: 16,
								"aria-hidden": "true",
								style: {
									flex: "none",
									transform: open ? "none" : "rotate(-90deg)",
									transition: "transform .16s",
								},
							}),
							jsxRuntime.jsx("span", {
								children: t("title"),
							}),
							open
								? null
								: jsxRuntime.jsx(
										"span",
										{
											key: "summary",
											style: {
												color: "var(--dsw-alias-label-tertiary)",
												fontSize: "12px",
												fontWeight: 400,
											},
											children: t("summary"),
										},
										"summary",
									),
						],
					}),
					open
						? jsxRuntime.jsxs(
								"div",
								{
									id: bodyId,
									style: {
										display: "flex",
										flexDirection: "column",
										gap: "12px",
									},
									children: [
										jsxRuntime.jsx("p", {
											style: {
												margin: 0,
												color: "var(--dsw-alias-label-secondary)",
												fontSize: "13px",
												lineHeight: "20px",
											},
											children: t("description"),
										}),
										jsxRuntime.jsx(primitives.SettingsForm, {
											labels: {
												unavailable: t("unavailable"),
												readOnly: t("readOnly"),
												saveFailed: t("saveFailed"),
												save: t("save"),
												saving: t("saving"),
											},
											state,
											onSave: props.save,
											onDiscard: props.discard,
											children: jsxRuntime.jsxs(jsxRuntime.Fragment, {
												children: [
													jsxRuntime.jsx(primitives.SettingsValueField, {
														id: `${bodyId}-launch`,
														label: t("launchCommand"),
														hint: t("launchCommandHint"),
														placeholder: t("launchPlaceholder"),
														overriddenLabel: t("overridden"),
														resetLabel: t("reset"),
														invalidLabel: t("invalidCommand"),
														disabled,
														...state.launchCommand,
														onEdit: (text) => {
															props.edit("launchCommand", text);
														},
														onReset: () => {
															props.resetField("launchCommand");
														},
													}),
													jsxRuntime.jsx(primitives.SettingsValueField, {
														id: `${bodyId}-ida`,
														label: t("idaCommand"),
														hint: t("idaCommandHint"),
														placeholder: t("idaPlaceholder"),
														overriddenLabel: t("overridden"),
														resetLabel: t("reset"),
														invalidLabel: t("invalidIda"),
														disabled,
														...state.idaCommand,
														onEdit: (text) => {
															props.edit("idaCommand", text);
														},
														onReset: () => {
															props.resetField("idaCommand");
														},
													}),
												],
											}),
										}),
									],
								},
							)
						: null,
				],
			});
		}
		//#endregion

		//#region index.js
		/** Profile entry id of the bundle's root row, whose Config owns the settings. */
		const ENTRY_ID = "ida-analyst-loader";
		/** Bundle package name the Plugins page keys this configuration section on. */
		const BUNDLE_ID = "@bookqaq/dsh-ida-analyst-preset";
		/** Services required to render into the bundle's page. */
		const inject = ["slots", "locale", "configForms"];

		/**
		 * Contribute the bundle's settings section to the Plugins page.
		 *
		 * @param {import("@deepseek-ai/cordis").Context} ctx - browser plugin context.
		 */
		function apply(ctx) {
			ctx.effect(
				() =>
					ctx.locale.register(NS, {
						en,
						zh,
					}),
				"dsh-ida-analyst-preset: dictionaries",
			);
			const form = ctx.configForms.get(ENTRY_ID);
			const model = new primitives.SettingsFormModel(form, [launchCommandField, idaCommandField]);
			const store = model.bind(() => ({
				...model.shell(),
				launchCommand: model.field("launchCommand"),
				idaCommand: model.field("idaCommand"),
			}));
			ctx.effect(
				() => () => {
					model.dispose();
				},
				"dsh-ida-analyst-preset: form subscription",
			);
			ctx.effect(
				() =>
					ctx.configForms.whileServed([ENTRY_ID], () =>
						ctx.slots.inject("plugins.bundle.config", () =>
							ctx.slots.register(
								{
									name: "plugins.bundle.config",
									key: BUNDLE_ID,
									locale: NS,
									inject: () => ({
										hooks: { loaderSettings: store },
										...model.actions(),
									}),
								},
								LoaderSettings,
							),
						),
					),
				"dsh-ida-analyst-preset: settings section",
			);
		}
		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
