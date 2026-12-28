import { Collapsible, IconButton, SideNavigation, Tooltip } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ChevronRightIcon,
	CloseIcon,
	ErrorLine,
	useAction,
	useHeld,
	useLinks,
	useLocate,
	useMessages,
	useNames,
} from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { useEffect, useId, useLayoutEffect, useState } from "react";
import { COMMAND_SHOWN, Lane, SeatAgent, SeatCommand, type SeatRow } from "./contract.ts";
import styles from "./lane.module.css";
import { messages } from "./messages.ts";
import { presses } from "./src/presses.ts";
import { isCut, shownCommand } from "./src/shown.ts";

const SEATS = ["seats"] as const;
const COMMAND = ["command"] as const;
const AGENT = ["agent"] as const;

/** The lines of the machines, in the coding app's rail; nothing while no heavy command runs or waits. */
export function LaneSection({ root }: { readonly root: WorkspaceId }) {
	const hold = useHeld(Lane, {}, SEATS);
	const seats = hold.kind === "ready" ? hold.held.data.seats : [];
	const machines = [...new Set(seats.map(({ machine }) => machine))];
	const takes = usePresses(machines.join());
	return machines.map((machine) => (
		<MachineLine
			key={machine}
			machine={machine}
			root={root}
			seats={seats.filter((row) => row.machine === machine)}
			takes={takes}
		/>
	));
}

const keyOf = ({ session, seat }: SeatRow) => `${session}/${seat}`;
type Takes = (row: SeatRow) => boolean;

/** Whether a press on a row's X counts (`presses`), over the lines of all `machines`. */
function usePresses(machines: string): Takes {
	const [guard] = useState(presses);
	const [measure] = useState(() => () => {
		const tops = new Map<string, number>();
		for (const stop of document.querySelectorAll<HTMLElement>("[data-lane-stop]")) {
			// Within what scrolls: scrolling is the person's own move.
			const around = stop.closest("[data-lane]")!.parentElement!;
			// The row, not its X: a finger makes the X larger for a moment, which is no move.
			const row = stop.closest("[data-lane-seat]")!;
			const top = row.getBoundingClientRect().top - around.getBoundingClientRect().top + around.scrollTop;
			tops.set(stop.dataset.laneStop!, Math.round(top));
		}
		guard.placed(tops, performance.now());
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: other machines are other elements
	useLayoutEffect(() => {
		const sizes = new ResizeObserver(measure);
		const rows = new MutationObserver(measure);
		for (const line of document.querySelectorAll("[data-lane]")) {
			const around = line.parentElement!;
			for (const element of [around, ...around.children]) sizes.observe(element);
			rows.observe(around, { childList: true, subtree: true });
		}
		return () => {
			sizes.disconnect();
			rows.disconnect();
		};
	}, [machines, measure]);
	return (row) => {
		measure();
		return guard.takes(keyOf(row), performance.now());
	};
}

function MachineLine({
	root,
	machine,
	seats,
	takes,
}: {
	readonly root: WorkspaceId;
	readonly machine: SeatRow["machine"];
	readonly seats: readonly SeatRow[];
	readonly takes: Takes;
}) {
	const { t } = useMessages(messages);
	const label = useId();
	const machines = useMachines(root);
	const name = machines.kind === "ready" ? machines.rows.find((row) => row.machine === machine)?.name : undefined;
	const waiting = seats.filter(({ ahead }) => ahead > 0);
	const list = (rows: readonly SeatRow[]) => (
		<SideNavigation.List className={styles.list}>
			{rows.map((row) => (
				<Seat key={keyOf(row)} row={row} takes={takes} />
			))}
		</SideNavigation.List>
	);
	return (
		<SideNavigation.Root aria-labelledby={label} data-lane={machine}>
			<SideNavigation.Group aria-labelledby={label} role="group">
				<SideNavigation.GroupLabel className={styles.label} id={label}>
					{name === undefined ? t("lane") : t("laneOn", name)}
				</SideNavigation.GroupLabel>
				{list(seats.filter(({ ahead }) => ahead === 0))}
				{waiting.length === 0 ? null : (
					<Collapsible.Root>
						<Collapsible.Trigger className={styles.fold}>
							{t("waiting", waiting.length)}
							<ChevronRightIcon aria-hidden="true" className={styles.chevron} />
						</Collapsible.Trigger>
						<Collapsible.Panel>{list(waiting)}</Collapsible.Panel>
					</Collapsible.Root>
				)}
			</SideNavigation.Group>
		</SideNavigation.Root>
	);
}

function Seat({ row, takes }: { readonly row: SeatRow; readonly takes: Takes }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const names = useNames();
	const target = { kind: "workspace", workspace: row.session } as const;
	const located = useLocate(target);
	const hold = useHeld(SeatCommand, { session: row.session, seat: row.seat }, COMMAND);
	const command = hold.kind === "ready" ? hold.held.data.command : undefined;
	const shown = shownCommand(command ?? "");
	const named = useHeld(SeatAgent, { session: row.session, seat: row.seat }, AGENT);
	const agent = named.kind === "ready" ? named.held.data.agent : "";
	const stop = hold.kind === "ready" ? hold.held.can.stop : undefined;
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const minutes = useMinutes(row.startedAt);
	const state = row.stopped
		? t("stopping")
		: minutes !== undefined
			? t("runningFor", minutes)
			: row.ahead === 0
				? t("starting")
				: t("inLine", row.ahead);
	return (
		<SideNavigation.Item className={styles.seat} data-lane-seat={row.seat}>
			<div className={styles.words}>
				<div className={styles.who}>
					{located.kind === "ready" && located.placement === "workspace" ? (
						<a className={styles.session} href={links.href(target)}>
							{names.place(located.row.kind, located.row.name)}
						</a>
					) : (
						<span className={styles.session}>{t("otherSession")}</span>
					)}
					{agent === "" ? null : (
						<span className={styles.agent} title={agent}>
							{agent}
						</span>
					)}
				</div>
				{command === undefined ? null : <Command kept={command} />}
				<span className={styles.state} data-lane-state="">
					{state}
				</span>
				{action.error === undefined ? null : <ErrorLine text={action.error} />}
			</div>
			{stop === undefined || row.stopped ? null : (
				<Tooltip.Root>
					<Tooltip.Trigger
						render={
							<IconButton
								aria-label={t("stop", agent === "" ? shown : `${agent}: ${shown}`)}
								data-lane-stop={keyOf(row)}
								disabled={action.pending}
								focusableWhenDisabled
								hierarchy="tertiary"
								onClick={() => {
									if (takes(row)) void action.run((ctx) => stop.end({}, ctx));
								}}
							/>
						}
					>
						<CloseIcon />
					</Tooltip.Trigger>
					<Tooltip.Portal>
						<Tooltip.Positioner>
							<Tooltip.Popup>{t("stopShort")}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
			)}
		</SideNavigation.Item>
	);
}

/** A command on one line without its start; at a press all of it that the seat keeps. */
function Command({ kept }: { readonly kept: string }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	const cut = isCut(kept);
	const whole = cut && !kept.endsWith("…") ? `${kept}…` : kept;
	const note = t("cut", COMMAND_SHOWN - 1);
	return (
		<button aria-expanded={open} className={styles.command} onClick={() => setOpen(!open)} type="button">
			<code title={cut ? `${whole}\n${note}` : whole}>{open ? whole : shownCommand(whole)}</code>
			{open && cut ? <span className={styles.cut}>{note}</span> : null}
		</button>
	);
}

/** Whole minutes since `from`, counted while shown. */
function useMinutes(from: number | undefined): number | undefined {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (from === undefined) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 10_000);
		return () => clearInterval(timer);
	}, [from]);
	return from === undefined ? undefined : Math.max(0, Math.floor((now - from) / 60_000));
}
