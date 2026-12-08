import {
	ArtefactContent,
	type BoundArtefact,
	type OpportunityAssessmentFrontMatter,
	parseAssessmentFrontMatter,
} from "@factory/contracts";
import { apiGet } from "../api.ts";
import { useResource } from "../resource.ts";

/** Must match the type the Stage 1 workflow reports (the engine's ASSESSMENT_ARTEFACT_TYPE). */
const ASSESSMENT_TYPE = "opportunity_assessment";

/**
 * The verdict and score of the assessment bound to an approval, or null when there is none or it
 * has not loaded. The engine reads the same numbers itself when it records the decision, so this
 * only decides what the card shows, not what is enforced.
 */
export function useAssessmentFront(
	artefacts: readonly BoundArtefact[],
): OpportunityAssessmentFrontMatter | null {
	const target = artefacts.find((a) => a.type === ASSESSMENT_TYPE);
	const { state } = useResource(async () => {
		if (!target) return null;
		const { content } = await apiGet(`/artefacts/${target.id}/content`, ArtefactContent);
		const parsed = parseAssessmentFrontMatter(content);
		return parsed.ok ? parsed.value : null;
	}, 0);
	return state.kind === "ok" ? state.data : null;
}
