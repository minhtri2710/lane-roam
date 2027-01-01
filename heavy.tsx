import { Button, Field, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	ErrorLine,
	type ThingSettingsProps,
	useAction,
	useHeld,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { HeavyCommands } from "./contract.ts";
import { messages } from "./messages.ts";

const INFO = ["info"] as const;
const COMMANDS = ["commands"] as const;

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
	const kept = hold.held.data.commands.join("\n");
	if (edit === undefined) return kept === "" ? null : <Text>{`${t("heavy")}: ${kept.replaceAll("\n", ", ")}`}</Text>;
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
