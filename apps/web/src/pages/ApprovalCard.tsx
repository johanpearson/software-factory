import type { ApprovalView } from "@factory/contracts";
import { ApprovalDetails } from "./ApprovalDetails.tsx";
import { ArtefactList } from "./ArtefactList.tsx";
import { ArtefactView } from "./ArtefactView.tsx";
import { DecisionForm } from "./DecisionForm.tsx";
import { useAssessmentFront } from "./useAssessmentFront.ts";
import { isAgainstVerdict, VerdictBanner } from "./VerdictBanner.tsx";

export function ApprovalCard({
	approval,
	onDecided,
}: {
	approval: ApprovalView;
	onDecided: () => void;
}) {
	const front = useAssessmentFront(approval.artefacts);
	return (
		<article aria-label={approval.requestedAction}>
			<ApprovalDetails approval={approval} />
			<VerdictBanner front={front} />
			<h4>Artefacts</h4>
			{approval.artefacts.length === 0 ? (
				<ArtefactList artefacts={[]} />
			) : (
				approval.artefacts.map((a) => <ArtefactView key={a.id} artefact={a} />)
			)}
			<DecisionForm
				approvalId={approval.id}
				againstVerdict={isAgainstVerdict(front)}
				onDecided={onDecided}
			/>
		</article>
	);
}
