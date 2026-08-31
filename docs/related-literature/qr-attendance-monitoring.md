# Related Study — QR Code-Based Attendance Monitoring System

> **Status: DRAFT — citation incomplete.** This entry was written from a prose summary supplied by the
> researcher, not from the source publication. Every bibliographic field below marked `[REQUIRED]` must be
> filled in from the actual paper before this is submitted. Nothing in this document invents an author,
> year, venue, sample size, or statistic that was not in the supplied summary.

---

## 1. Citation

| Field     | Value                                                                    |
| --------- | ------------------------------------------------------------------------ |
| Author(s) | `[REQUIRED]`                                                             |
| Year      | `[REQUIRED]`                                                             |
| Title     | `[REQUIRED — full title as printed]`                                     |
| Venue     | `[REQUIRED — journal, conference, or degree-granting institution]`       |
| DOI / URL | `[REQUIRED]`                                                             |
| Type      | `[REQUIRED — journal article / conference paper / undergraduate thesis]` |

**Why this matters:** a related study cited without verifiable bibliographic detail is the single most
common reason an RRL chapter gets sent back in revision. If you cannot locate the original source, this
entry should be dropped rather than cited loosely.

---

## 2. What the study examined

The study developed and evaluated a QR code-based attendance monitoring system intended to replace manual
attendance checking in an academic setting. Its stated purpose was to make attendance capture **faster,
easier, and more accurate** than the manual process it replaced.

The evaluation focused on two dimensions:

- **Usability** — how workable the system was for the people operating it.
- **Performance** — how the system behaved in actual use.

---

## 3. Reported findings

**Benefits.** The system reduced the manual workload associated with attendance checking. Recording
attendance by scanning a QR code was found to be faster and easier than manual roll-call or paper-based
recording, and produced more accurate records.

**Limitations acknowledged by the authors.** The study did not present the system as finished. It
identified three areas requiring further development:

1. **Stability** — reliability of the system in sustained operation.
2. **Security** — protection of the attendance data and of the capture mechanism itself.
3. **User support** — the assistance, documentation, and training available to users.

> **Gap in the available summary.** The supplied summary reports these findings qualitatively only. The
> following details are absent and should be extracted from the source if it is to carry real evidentiary
> weight in your chapter: sample size and respondent composition; the evaluation instrument used (SUS,
> ISO 25010, TAM, or a researcher-made questionnaire); numeric usability or satisfaction scores; measured
> time-per-student or time-per-class savings; accuracy or error rates; and the deployment scale and
> duration. Without at least some of these, this source can support a _claim of direction_ but not a
> _claim of magnitude_ — so avoid writing sentences like "significantly reduced" or "improved by X%".

---

## 4. Draft RRL paragraph

Two registers are offered. Use one; do not paste both.

### 4a. Conservative version — safe with only the summary in hand

> A study on a QR code-based attendance monitoring system examined the usability and performance of an
> automated alternative to manual attendance checking in an academic setting `[Author, Year]`. The system
> was found to make attendance recording faster, easier, and more accurate than the manual process it
> replaced, with a corresponding reduction in the clerical workload borne by instructors. The authors
> nonetheless declined to characterise the system as production-ready, identifying system stability,
> security, and user support as areas requiring further development. The study is therefore instructive in
> two directions at once: it substantiates the operational case for scan-based identification over manual
> record-keeping, while indicating that the non-functional requirements surrounding such a system
> determine whether those operational gains survive sustained deployment.

### 4b. Fuller version — use only after you extract the numbers

> `[Author, Year]` developed and evaluated a QR code-based attendance monitoring system for `[setting]`,
> assessing it against `[instrument]` with `[n]` respondents comprising `[composition]`. The system
> obtained `[score]`, and reduced attendance capture time from `[baseline]` to `[result]` while improving
> record accuracy `[figure]`. The authors reported that the system reduced the manual workload of
> attendance checking, but identified stability, security, and user support as areas requiring further
> development before wider deployment.

---

## 5. Synthesis — relevance to a scan-based identification system

> _This section assumes the parent study is IdentiPet, the NFC/QR pet identification system for a City
> Veterinary Office. If the parent study is something else, delete this section — the entry above stands
> on its own._

The relevance of this study is **structural rather than topical**. It concerns students, not animals, but
it is an instance of the same problem class: replacing a manual, paper-mediated identification-and-record
process with a scan-mediated one, and then discovering that the difficulty migrates from data capture to
data governance.

Three specific transfers are worth drawing out in the chapter:

**On the operational premise.** The study supports the foundational assumption that scan-based
identification meaningfully outperforms manual lookup on speed, ease, and accuracy. This is the same
premise underlying tag-based pet identification, and it is useful to have it evidenced rather than
assumed.

**On the security limitation.** The study's security finding is the most directly transferable, and it
generalises beyond QR specifically. An attendance QR code is a _bearer credential_ — anything that can
present the code is treated as the legitimate holder, which is precisely why QR attendance systems are
vulnerable to screenshot sharing and proxy attendance. The same failure mode threatens any tag-based
identification scheme. It is the reason a well-designed successor system stores only an opaque,
server-resolved token rather than meaningful data on the tag itself, resolves that token through a
rate-limited server function rather than trusting the client, and logs every resolution attempt including
the failures. The related study establishes the vulnerability; the design response is the contribution.

**On stability and user support.** These two are frequently treated as polish and deferred. This study
found otherwise — they surfaced as primary findings in evaluation. For a field-deployed system operating
on intermittent connectivity, that argues for treating offline behaviour, synchronisation integrity, and
explicit system-state feedback as first-class functional requirements rather than late-stage refinements.

---

## 6. Research gap this study leaves open

Stated conservatively, and defensible from the summary alone:

> Existing work establishes that QR code-based scanning reduces the manual burden of attendance capture
> and improves record accuracy, but reports stability, security, and user support as unresolved. The
> security concern is intrinsic to the QR mechanism rather than incidental to any one implementation: a
> visually reproducible code functions as a bearer credential and can be shared, photographed, or replayed
> by a party who is not present. Prior studies identify this weakness without resolving it. The present
> study addresses the gap by `[state your contribution — e.g. adopting a hardware-bound tag whose payload
is a random opaque token carrying no identifying data, resolved server-side under rate limiting with
every attempt audited]`.

---

## 7. Corroborating source — VERIFIED

One source was located and verified against its actual PDF (retrieved, converted to text, and read in
full — not judged from an abstract or a search-result snippet). It is safe to cite.

> Maleriado, M. A. C., & Carreon, J. R. (2019). _The Features of Quick Response (QR) Code as an Attendance
> Monitoring System: Its Acceptability and Implication to Classroom._ The Asian Conference on Education &
> International Development 2019: Official Conference Proceedings. The International Academic Forum
> (IAFOR). https://papers.iafor.org/wp-content/uploads/papers/aceid2019/ACEID2019_44683.pdf

**No DOI is printed on the paper.** Do not add one.

**Why this source is unusually well matched to your chapter:** it is Philippine (General Emilio Aguinaldo
National High School), it evaluates a QR attendance workflow against an ISO 9126-adapted instrument, and
its per-dimension breakdown lines up closely with the limitations your summarised study reports.

| Dimension (ISO 9126-adapted)   | Teachers | Students | Total    | Interpretation         |
| ------------------------------ | -------- | -------- | -------- | ---------------------- |
| Reliability                    | 4.27     | 4.51     | 4.39     | Very Highly Acceptable |
| Efficiency                     | 4.32     | 4.75     | 4.54     | Very Highly Acceptable |
| Accuracy                       | 4.43     | 4.60     | 4.52     | Very Highly Acceptable |
| Usability                      | 4.42     | 4.66     | 4.54     | Very Highly Acceptable |
| **Security & confidentiality** | **3.92** | **3.98** | **3.95** | **Highly Acceptable**  |
| **Composite**                  | **4.27** | **4.50** | **4.39** | Very Highly Acceptable |

Design: descriptive, purposive sampling, 20 teacher-users and 36 students (n = 56), first quarter of
academic year 2018–2019. Scale bands: 4.21–5.00 Very Highly Acceptable; 3.41–4.20 Highly Acceptable.

**The finding that matters most.** Security was the _only_ dimension not rated Very Highly Acceptable, and
the authors name the cause directly: the program is not protected by an access password. This is a second,
independent observation of the same pattern your summarised study reports — security is the weak dimension
of QR attendance systems, and it is weak for structural reasons rather than through poor implementation.
Two independent sources reporting it turns a single-study observation into a defensible premise.

**A useful secondary detail:** the paper reports that QR generation and scanning work without an internet
connection. That is a genuine operational advantage of QR over server-dependent capture, and it is worth
acknowledging rather than glossing over when you argue for a different mechanism.

**Cite with these caveats.** The 20 teachers were drawn from various places in the country while the 36
students were the researcher's own classes, which invites a self-selection concern worth one clause of
acknowledgement. The paper is conference proceedings, not a peer-reviewed journal article. It also
contains a minor internal inconsistency — the introduction writes "2018" where the abstract writes
"2018–2019"; cite the latter.

> **This is almost certainly NOT the study you summarised — do not merge them.** Your summary lists
> **user support** as a limitation, which is not among this paper's five dimensions. They are two different
> studies that happen to converge on the security finding. Cite them separately. Presenting one as the
> other would be a fabricated citation.

### Search was incomplete — unverified leads

The literature sweep was cut short: 15 of 20 verification agents died on a session usage limit before
finishing. Candidate titles below surfaced in search but were **never verified**, so they are leads to
check, **not citations**. Do not put any of them in your chapter until you have opened the actual paper.

- "A Students Attendance System Using QR Code…"
- "Online Student Attendance System Using QR…"
- "A Practical QR Code-based Attendance Sys…"
- "Fraud Mitigation in Attendance Monitorin…"
- "Implementation of QR Code Attendance Sec…"
- "Location-aware Event Attendance System u…"
- "Technology Acceptance of QR Code Recogni…"
- "From Paper to Pixels: An Investigation o…"
- "Technology-Assisted Attendance Monitorin…"
- "Enhancing Attendance Tracking Efficiency…"
- "Streamlining Attendance Management in Ed…"
- "Utilizing QR Codes for Smart and Low-cos…"

The fraud-mitigation and location-aware titles are the most promising for the security argument, since
proxy attendance and geofencing are exactly the mitigations that follow from the bearer-credential
problem. Re-running the sweep would verify these.

---

## 8. Outstanding actions

- [ ] Recover the full citation and complete the table in §1
- [ ] Extract sample size, instrument, and any numeric results; upgrade §4a to §4b if available
- [ ] Confirm whether the study is peer-reviewed or an unpublished thesis — this affects how much weight it can carry
- [ ] Decide whether §5 applies, or retarget it to the actual parent study
- [ ] Add corroborating sources so this claim does not rest on a single citation _(search in progress)_
