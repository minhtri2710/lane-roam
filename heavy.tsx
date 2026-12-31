import { Button, Field, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	ErrorLine,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useHeld,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { HeavyCommands } from "./contract.ts";
import { messages } from "./messages.ts";
import { DEFAULTS, type Default } from "./src/suites.ts";

const INFO = ["info"] as const;
const COMMANDS = ["commands", "off"] as const;

/** A project's heavy commands, in the heavy lane's settings there; nothing at any other place. */
export function HeavySetting({ workspace }: ThingSettingsProps) {
	const place = useWorkspace(workspace, INFO);
	return place.kind === "ready" && place.held.data.info.kind === Project.name ? <Heavy project={workspace} /> : null;
}

const linesOf = (text: string) =>
	text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");

export function Heavy({ project }: { readonly project: WorkspaceId }) {
	const { t } = useMessages(messages);
	const hold = useHeld(HeavyCommands, { project }, COMMANDS);
	const edit = hold.kind === "ready" ? hold.held.can.edit : undefined;
	const action = useAction(edit);
	/** What the person typed and has not saved. */
	const [draft, setDraft] = useState<string>();
	if (hold.kind !== "ready") return null;
	const { commands, off } = hold.held.data;
	const kept = commands.join("\n");
	const defaults = (
		<>
			<RowHeading>{t("defaults")}</RowHeading>
			<RowList>
				{DEFAULTS.map((id) => (
					<DefaultRow edit={edit} id={id} key={id} on={!off.includes(id)} />
				))}
			</RowList>
			<RowNote>{t("defaultsNote")}</RowNote>
		</>
	);
	if (edit === undefined)
		return (
			<Stack align="stretch" gap="xSmall">
				{defaults}
				{kept === "" ? null : <Text>{`${t("heavy")}: ${kept.replaceAll("\n", ", ")}`}</Text>}
			</Stack>
		);
	const save = async () => {
		if (draft === undefined) return;
		const saved = await action.run(async (ctx) => {
			await edit.set({ commands: linesOf(draft) }, ctx);
			return true;
		});
		if (saved) setDraft(undefined);
	};
	return (
		<Stack align="stretch" gap="xSmall">
			{defaults}
			<Field.Root>
				<Field.Label>{t("heavy")}</Field.Label>
				<TextArea onChange={(event) => setDraft(event.target.value)} rows={4} value={draft ?? kept} />
				<Field.Description>{t("heavyNote")}</Field.Description>
			</Field.Root>
			<ErrorLine text={action.error} />
			{draft === undefined || draft === kept ? null : (
				<Button disabled={action.pending} onClick={() => void save()}>
					{t("heavySave")}
				</Button>
			)}
		</Stack>
	);
}

type Edit = NonNullable<Parameters<typeof useAction>[0]> & {
	readonly turn: (args: { id: Default; on: boolean }, ctx: Context) => Promise<unknown>;
};

function DefaultRow({ id, on, edit }: { readonly id: Default; readonly on: boolean; readonly edit: Edit | undefined }) {
	const { t } = useMessages(messages);
	const action = useAction(edit);
	return (
		<>
			<SwitchRow
				checked={on}
				disabled={action.pending}
				label={t("defaultOf", id)}
				onChange={edit && ((to) => void action.run((ctx) => edit.turn({ id, on: to }, ctx)))}
			/>
			{action.error === undefined ? null : (
				<li>
					<ErrorLine text={action.error} />
				</li>
			)}
		</>
	);
}
