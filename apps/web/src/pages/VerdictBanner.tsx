import type { OpportunityAssessmentFrontMatter } from "@factory/contracts";

export const isAgainstVerdict = (front: OpportunityAssessmentFrontMatter | null) =>
	front !== null && front.verdict !== "pursue";

/** Shown above the documents, so the verdict is read before the document is. */
export function VerdictBanner({ front }: { front: OpportunityAssessmentFrontMatter | null }) {
	if (!front) return null;
	return (
		<p>
			<strong>
				Verdict: {front.verdict} · Score: {front.score}
			</strong>
			{isAgainstVerdict(front) && (
				<> — approving goes against this verdict. You may, but say why in the reason.</>
			)}
		</p>
	);
}
