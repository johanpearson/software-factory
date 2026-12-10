import type { ReactNode } from "react";
import { z } from "zod";
import { apiPost } from "./api.ts";
import { Approvals } from "./pages/Approvals.tsx";
import { Cost } from "./pages/Cost.tsx";
import { IdeaDetail } from "./pages/IdeaDetail.tsx";
import { Ideas } from "./pages/Ideas.tsx";
import { Overview } from "./pages/Overview.tsx";
import { ProductDetail } from "./pages/ProductDetail.tsx";
import { Products } from "./pages/Products.tsx";
import { RunDetail } from "./pages/RunDetail.tsx";
import { Runs } from "./pages/Runs.tsx";
import { Settings } from "./pages/Settings.tsx";
import { Usage } from "./pages/Usage.tsx";
import { Workflows } from "./pages/Workflows.tsx";
import { parseRoute, type Route } from "./route.ts";
import { useHash } from "./use-hash.ts";

/** What each route shows; the mapped type makes a new route kind fail to compile until added. */
const PAGES: { [K in Route["kind"]]: (route: Extract<Route, { kind: K }>) => ReactNode } = {
	overview: () => <Overview />,
	ideas: () => <Ideas />,
	idea: (route) => <IdeaDetail id={route.id} />,
	products: () => <Products />,
	product: (route) => <ProductDetail id={route.id} />,
	runs: () => <Runs />,
	run: (route) => <RunDetail id={route.id} />,
	approvals: () => <Approvals />,
	usage: () => <Usage />,
	cost: () => <Cost />,
	workflows: () => <Workflows />,
	settings: () => <Settings />,
	not_found: () => <p>Page not found.</p>,
};

function renderPage(route: Route): ReactNode {
	// TypeScript cannot tie the looked-up renderer to this route's kind.
	const render = PAGES[route.kind] as (route: Route) => ReactNode;
	return render(route);
}

export function Shell({ onLogout }: { onLogout: () => void }) {
	const route = parseRoute(useHash());

	async function logout() {
		await apiPost("/auth/logout", z.undefined());
		onLogout();
	}

	return (
		<>
			<header>
				<strong>Software Factory</strong>
				<nav>
					<a href="#/overview">Overview</a> <a href="#/ideas">Ideas</a>{" "}
					<a href="#/products">Products</a> <a href="#/runs">Runs</a>{" "}
					<a href="#/approvals">Approvals</a> <a href="#/usage">Usage</a> <a href="#/cost">Cost</a>{" "}
					<a href="#/workflows">Workflows</a> <a href="#/settings">Settings</a>
				</nav>
				<button type="button" onClick={logout}>
					Sign out
				</button>
			</header>
			<main>{renderPage(route)}</main>
		</>
	);
}
