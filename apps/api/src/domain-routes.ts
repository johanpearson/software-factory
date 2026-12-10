import type { FastifyInstance } from "fastify";
import { type ApprovalsDeps, registerApprovalRoutes } from "./approvals-routes.ts";
import { type ArtefactsDeps, registerArtefactRoutes } from "./artefacts-routes.ts";
import type { AuthModule } from "./auth/index.ts";
import { type DefinitionsDeps, registerDefinitionRoutes } from "./definitions-routes.ts";
import { type IdeasDeps, registerIdeaRoutes } from "./ideas-routes.ts";
import { type ProductsDeps, registerProductRoutes } from "./products-routes.ts";
import { type RunsDeps, registerRunRoutes } from "./runs-routes.ts";
import { registerSettingsRoutes, type SettingsDeps } from "./settings-routes.ts";
import { registerUsageRoutes, type UsageDeps } from "./usage-routes.ts";
import { registerWorkerRoutes, type WorkerDeps } from "./worker-routes.ts";

export interface AppDeps
	extends Omit<ApprovalsDeps, "engine">,
		Omit<WorkerDeps, "engine">,
		Omit<ArtefactsDeps, "engine">,
		Omit<ProductsDeps, "engine"> {
	engine: ApprovalsDeps["engine"] &
		WorkerDeps["engine"] &
		RunsDeps["engine"] &
		UsageDeps["engine"] &
		IdeasDeps["engine"] &
		ProductsDeps["engine"] &
		ArtefactsDeps["engine"] &
		DefinitionsDeps["engine"] &
		SettingsDeps["engine"];
	auth: AuthModule;
}

export function registerDomainRoutes(app: FastifyInstance, deps: AppDeps): void {
	deps.auth.registerRoutes(app);
	const registrars = [
		registerApprovalRoutes,
		registerRunRoutes,
		registerDefinitionRoutes,
		registerIdeaRoutes,
		registerProductRoutes,
		registerArtefactRoutes,
		registerUsageRoutes,
		registerSettingsRoutes,
		registerWorkerRoutes,
	];
	for (const register of registrars) register(app, deps);
}
