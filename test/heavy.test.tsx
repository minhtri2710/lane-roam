// The heavy commands of a project in its settings, in a page of a real browser on a real Pi.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { Source } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { Heavy } from "../heavy.tsx";

const BY: Source = { kind: "plugin", plugin: ids.plugin("test.maker") };
const LABEL = "Heavy commands of this project";

const madeProject = (at: ComponentPage) =>
	at.things.makeWorkspace({
		kind: Project.name,
		workspace: at.team,
		name: "App",
		input: { folder: "/" },
		by: BY,
	});

it("lets an editor set the commands, and saves nothing before Save", async () => {
	const at = await componentPage({ as: "editor" });
	at.render(<Heavy project={await madeProject(at)} />);
	const field = (await at.screen.findByLabelText(LABEL)) as HTMLTextAreaElement;
	assert.equal(field.value, "");
	assert.equal(at.screen.queryByRole("button", { name: "Save" }), null);
	await at.user.click(field);
	await at.user.type(field, "npm test");
	await at.user.keyboard("{Enter}{Enter}");
	await at.user.type(field, "cargo test");
	assert.equal(at.calls.log.filter(({ method }) => method === "set").length, 0);
	await at.user.click(await at.screen.findByRole("button", { name: "Save" }));
	await waitFor(() => assert.equal(at.screen.queryByRole("button", { name: "Save" }), null));
	assert.equal(field.value, "npm test\ncargo test");
});

it("lets an editor turn a default off and on", async () => {
	const at = await componentPage({ as: "editor" });
	at.render(<Heavy project={await madeProject(at)} />);
	const suite = () => at.screen.findByRole("switch", { name: "Vitest" });
	assert.equal((await suite()).getAttribute("aria-checked"), "true");
	for (const on of ["false", "true"]) {
		await at.user.click(await suite());
		await waitFor(async () => assert.equal((await suite()).getAttribute("aria-checked"), on));
	}
});

it("only shows them to a viewer", async () => {
	const at = await componentPage({ as: "viewer" });
	at.render(<Heavy project={await madeProject(at)} />);
	await at.loaded();
	assert.equal((await at.screen.findByRole("switch", { name: "Vitest" })).hasAttribute("data-disabled"), true);
	assert.equal(at.screen.queryByLabelText(LABEL), null);
	assert.equal(at.screen.queryByRole("button", { name: "Save" }), null);
});
