import { linesFromText } from "./loaders.js";
import type { SourceLine } from "./types.js";

// Small, made-up imitations of the two PDF layouts, for unit tests only.
// They copy the layout (tables of contents, headings, numbering), not the law.

export const EVIDENCE_FIXTURE = `EVIDENCE ACT, 2011
EXPLANATORY MEMORANDUM
This Act repeals the old Act.
ARRANGEMENT OF SECTIONS
PART I- GENERAL
1. Evidence may be given of facts in issue and relevant facts.
2. Evidence in accordance with section 1 generally admissible.
PART IX - BURDEN OF PROOF
3. Burden of proof.
EVIDENCE ACT 2011
An Act to repeal the Evidence Act and enact a new Evidence Act.
ENACTED by the National Assembly as follows -
PART 1 - GENERAL
Relevant Evidence in Suits and Proceedings
1. Evidence may be given of facts in issue and relevant facts.
Evidence may be given in any suit of every fact in issue:
Provided that the court may exclude remote evidence.
2. Evidence in accordance with section 1 generally admissible.
All evidence given in accordance with section 1 shall be admissible.
PART IX - BURDEN OF PROOF
Burden and Standard of Proof
3. Burden of proof.
(1) Whoever desires any court to give judgment must prove the facts.
(2) The burden lies on the person who asserts.
I CERTIFY THAT THIS IS A TRUE COPY OF THE BILL.
CLERK TO THE NATIONAL ASSEMBLY`;

export const MCA_FIXTURE = `MATRIMONIAL CAUSES ACT
ARRANGEMENT OF SECTIONS
PART I
Jurisdiction
1. Institution of proceedings.
2. Grounds for dissolution of marriage.
FIRST SCHEDULE
Prohibited degrees
MATRIMONIAL CAUSES ACT
An Act to make provisions for matrimonial causes.
[1970 No. 18.]
PART I
Jurisdiction
1.Institution of proceedings
(1) A matrimonial cause shall be instituted only under this Act.
2. Grounds for dissolution of marriage
(1) A petition may be presented on the ground that the marriage has broken down.
(2) The court shall hold the marriage broken down if the respondent has refused to consummate it.
SCHEDULES
FIRST SCHEDULE
[Section 3.]
Prohibited degrees
Ancestress Wife's mother
MATRIMONIAL CAUSES ACT
SUBSIDIARY LEGISLATION
1. Matrimonial Causes Rules.
MATRIMONIAL CAUSES RULES
ARRANGEMENT OF RULES
ORDER I
Preliminary
1. Short title.
2. Interpretation.
ORDER II
Petitions
1. Petition to be in Form 1.
2. Contents of petition.
MATRIMONIAL CAUSES RULES
[S.l. 44 of 1983.]
[Commencement.]
ORDER1
Preliminary
1. Short title
These Rules may be cited as the Matrimonial Causes Rules.
2. Interpretation
In these Rules, unless the contrary intention appears, the Act means the Matrimonial Causes Act.
ORDER II
Petitions
PART 1
General
1. Petition to be in Form 1
A petition shall be in accordance with Form 1.
2. Contents of petition
A petition shall state the facts relied on.
SCHEDULES
FIRST SCHEDULE
[Order I.]
FORM 1
[Order II, rule 1.]
Petition for dissolution of marriage
(Title)
The petition of A.B. ............................................................ shows that the marriage has broken down.
SECOND SCHEDULE
[Order XX.]
Court Fees
1. Filing a petition .......... 10.00`;

export function fixtureLines(text: string): SourceLine[] {
  return linesFromText(text, 1);
}
