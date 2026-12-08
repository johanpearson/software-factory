import type { IdeaView } from "@factory/contracts";
import { ArchiveIdeaButton } from "./ArchiveIdeaButton.tsx";
import { EditIdeaForm } from "./EditIdeaForm.tsx";
import { canArchive } from "./IdeasTable.tsx";

/** Edit while captured, archive unless assessing; the API enforces the same rules. */
export function IdeaActions({ idea, onChange }: { idea: IdeaView; onChange: () => void }) {
	return (
		<>
			{idea.status === "captured" && <EditIdeaForm idea={idea} onSaved={onChange} />}
			{canArchive(idea) && <ArchiveIdeaButton ideaId={idea.id} onDone={onChange} />}
		</>
	);
}
