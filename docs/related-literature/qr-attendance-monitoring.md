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

## 7. Outstanding actions

- [ ] Recover the full citation and complete the table in §1
- [ ] Extract sample size, instrument, and any numeric results; upgrade §4a to §4b if available
- [ ] Confirm whether the study is peer-reviewed or an unpublished thesis — this affects how much weight it can carry
- [ ] Decide whether §5 applies, or retarget it to the actual parent study
- [ ] Add corroborating sources so this claim does not rest on a single citation _(search in progress)_
