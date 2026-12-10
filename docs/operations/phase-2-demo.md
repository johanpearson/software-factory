# Phase 2 exit demo

This records the run that closes Phase 2 and the MVP (issue #130). One idea went through the whole MVP flow on the Pro subscription: a researched assessment, the operator's acceptance, promotion to a product, `product.define`, and the operator's approval of the product scope. Each approved document was merged into the incubator repo.

Run on 2026-12-10. Database times below are UTC. The dashboard shows local time, which is one hour later. The exit criteria are MVP acceptance 2 in [11 §1](../phase-0/11-mvp-and-roadmap.md#1-mvp-definition) and the Phase 2 row of the roadmap.

The idea, "Warranty keeper", was made up for this demo, as the Phase 1b ideas were. The operator's real idea has not been through the flow yet. See [What the demo did not cover](#what-the-demo-did-not-cover).

## What the demo proves

| Exit criterion | Result |
|---|---|
| MVP acceptance 2: the approved idea becomes a Product, `product.define` produces the PRD, MVP scope and stories, and a second approval decides them | Yes. Product `67481e1d` was promoted from the accepted idea. Run `33793e9b` (`product.define` v2) wrote a PRD, personas, an MVP scope and 14 stories. The scope gate bound all 17 documents. The operator approved it, the run merged them into `johanpearson/factory-incubator` (PR #8), and the product became `defined`. |
| MVP acceptance 1, on the current code: assessment on the Pro subscription, a markdown artefact in the repo, an approval that references the commit SHA | Yes. Run `6052b815` (`opportunity.assess` v3) committed `ideas/079394df-…/opportunity-assessment.md` at `10731264`. The approval is bound to that commit and to the content hash `sha256:8c66c688…`. It was merged as PR #7. |
| Cost page: notional cost per product, and per week by role and workflow | Yes. The product page shows $0.4378 over 4 sessions: the assessment and the three define sessions. The cost page shows the same total under the product, and labels every figure as notional. |
| The code ratchet: no file scores below 10 | Yes. `pnpm ratchet --list` reports 257 of 257 source files and 117 of 117 test files at 10. |

## The run

| Time (UTC) | Event |
|---|---|
| 08:45:00 | The operator captures "Warranty keeper". |
| 08:45:09 | Assessment run `6052b815` starts. The `product_researcher` session runs for 39 s. |
| 08:46:07 | The assessment is committed and the acceptance gate opens. Verdict `park`, score 40. |
| 08:48:28 | The operator approves against the verdict, giving the reason "This is just a demo" (#122). The audit event records `againstVerdict: park`. The idea becomes `accepted`. |
| 08:48:32 | The merge step merges PR #7. The run succeeds. |
| 08:49:01 | The operator promotes the idea to the product "Warranty keeper" (`draft`). |
| 08:49:13 | The operator starts `product.define`. The product becomes `defining`. Run `33793e9b` enters the parallel `draft` step. |
| 08:49:51 | Branch `prd` (`product_manager`, 21 s session) commits `prd.md`. |
| 08:50:37 | Branch `personas` (`ux_researcher`, 20 s session) commits `personas.md`. The branches join. |
| 08:51:47 | `scope` (`product_manager`, 56 s session) commits `mvp.md` and stories `us-001` to `us-014`. The scope gate opens with 17 documents bound. |
| 08:55:18 | The operator approves the scope. The product becomes `defined` (audit event `product.defined`). |
| 08:55:22 | The merge step merges PR #8. The run succeeds. |

The two branches ran one after the other, not side by side. The worker runs one session at a time by default ([10 §4](../phase-0/10-cost-model.md#4-pro-subscription-capacity-management)), so the parallel step waits for a free slot. Worker concurrency is Phase 3 work.

What the agents decided on their own:

- The researcher gave `park` (score 40). It found a dozen or more similar receipt and warranty apps, and said its revenue estimate rests on its own assumptions. It also said it had set `park` rather than copying the `pursue` and 70 shown in the template's example.
- The PRD and the MVP scope both say the verdict was `park`, and scope "the smallest version worth building if the operator moves the idea to pursue". Neither overrides the assessment.
- The scope agent moved the PRD's paid plan to "later", made the claim pack PDF-only, and listed four decisions it left to the operator: launch country, platform, where extraction runs, and legal review of the claim-pack wording.

## Sessions and cost

| Step | Role | Model | Output tokens | Cache read | Notional cost |
|---|---|---|---|---|---|
| `assess` | `product_researcher` | `claude-sonnet-5-5` | 4,444 | 27,801 | $0.1542 |
| `prd` | `product_manager` | `claude-sonnet-5-5` | 2,515 | 22,793 | $0.0669 |
| `personas` | `ux_researcher` | `claude-sonnet-5-5` | 2,361 | 24,460 | $0.0654 |
| `scope` | `product_manager` | `claude-sonnet-5-5` | 8,346 | 25,647 | $0.1514 |
| **Total** | | | | | **$0.4378** |

The total is the one the product page shows. The rounded rows add up to $0.4379. The cost is what the tokens would cost at list price. The Pro plan billed nothing for these sessions. From idea to approved scope, the agents worked for 2 minutes 16 seconds. The two gates waited 5 minutes 52 seconds for the operator.

## Screenshots

![The acceptance card for the Warranty keeper assessment, with the agent's message, the park verdict warning, the pull request link, the commit and the assessment](phase-2-demo/1-assessment-approval.png)

The acceptance card. The line under the pull request link warns that approving goes against the `park` verdict, so the operator must give a reason.

![The product page while product.define runs: status defining, a link to the definition run and the notional cost so far](phase-2-demo/2-product-defining.png)

The product page just after "Define product". At this point the cost is the assessment's alone: $0.1542 over 1 session.

![The product.define run waiting at the scope gate, with the prd and personas branches, the draft step, the scope step and the scope agent's result](phase-2-demo/3-define-run.png)

The define run waiting at the scope gate. The branches are listed under `draft`, and the scope agent's result lists the choices it made and the four decisions left to the operator.

![The scope gate card with the MVP scope document rendered](phase-2-demo/4-scope-approval.png)

The scope gate card. It shows the bound documents one after another, starting with `mvp.md`. The agent message on this card is the PRD agent's, not the scope agent's; see [#196](https://github.com/johanpearson/software-factory/issues/196).

![The product page after approval: status defined and notional cost $0.4378 over 4 sessions](phase-2-demo/5-product-defined.png)

The product after approval: `defined`, with the notional cost of its 4 sessions.

![The cost page with notional cost by product per month, by role per week and by workflow per week](phase-2-demo/6-cost.png)

The cost page. "No product" holds the December sessions that belong to no product: assessments of ideas that were not promoted, and demo runs.

## What the demo did not cover

- **The operator's real idea.** The MVP definition speaks of "a real idea". This demo used a made-up one, so the flow is proven but no real product exists yet. Running the operator's own idea through it is still to do.
- **A change request at the scope gate.** The operator approved the first attempt. The revision loop on a parallel step (both branches run again with the reason) is covered by engine and API tests from #128, not by this demo.
- **A failed or cancelled define run.** #182 returns the product to `draft`, and tests cover it. Nothing failed in this demo.
- **The card's agent message.** On a gate that binds several producers, the card shows one producer's message, picked in no fixed order ([#196](https://github.com/johanpearson/software-factory/issues/196)).
- **The product's documents in the dashboard.** The product page still says "None written yet" after the merge. The documents are in the incubator repo and bound to the approval, but the page does not list them ([#197](https://github.com/johanpearson/software-factory/issues/197)).
- **Retiring a workflow version (#133).** Tested in CI and by the e2e smoke test. Not exercised in this demo.
