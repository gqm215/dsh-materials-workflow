---------------------------- MODULE StageMachine ----------------------------
(*
  dsh-materials-workflow v0.2 -- stage / confirmation / approval control plane.

  Formalises docs/specs/v0.2.md section 7.6 for a workflow with a human final
  approval gate (all three built-in workflows share this shape):

    confirm-requirement -> plan -> confirm-plan -> render -> verify
      -> approve-final -> publish

  (The built-in workflows' draft/extract/corpus stages are folded into the
  plan/render segments; plan and final rejections reopen to the plan / render
  segments. See formal/README.md for the exact abstraction and boundaries.)

  Safety only (no liveness). Environment assumptions are NOT proved here:
    * "approve" is the host userQuestions answer of a human; the model only
      proves that approval stages advance solely through a recorded approve
      action bound to the asked subject hash and asked revision, and that
      Submit cannot advance approval/publish. It does NOT prove the answerer
      is human (host trust assumption, docs/specs/v0.2.md section 7.6/7.7).
    * the manifest is frozen at start; TamperSource models a changed source
      file / manifest after start. Once tampered, no advancing commit exists.
    * publish preconditions (target absent, clean checks pass, hashes match)
      are an environment choice `pr` at approve-final / retry time.
    * candidate/sidecar/report subject components are abstracted to one
      token candidateHash; all final-subject fields move together.

  Bug = "none"      : correct protocol (positive control).
  Bug = "skip-gate" : negative control neg-skip-gate -- Submit ignores the
                      deterministic gate and advances anyway -> TLA-02 fails.

  TLA-01 / TLA-02 / TLA-03 / TLA-06 / TLA-07 are checked in StageMachine.cfg.
  TLA-04 / TLA-05 (lock, CAS, crash recovery, idempotent retry) are checked in
  ConcurrentCommit.tla.
*)
EXTENDS Naturals, FiniteSets, Sequences, TLC

CONSTANT Bug, MaxRev
ASSUME Bug \in {"none", "skip-gate"}
ASSUME MaxRev >= 9

N == 7
ReqIdx == 1
PlanIdx == 2
ConfirmPlanIdx == 3
RenderIdx == 4
VerifyIdx == 5
FinalIdx == 6
PublishIdx == 7

StageKind == <<"approval", "work", "approval", "render", "verify", "approval", "publish">>
WorkIdx == {PlanIdx, RenderIdx, VerifyIdx}
ApprovalIdx == {ReqIdx, ConfirmPlanIdx, FinalIdx}

GateOf(i) ==
  CASE i = ReqIdx -> "requirement"
    [] i = ConfirmPlanIdx -> "plan"
    [] i = FinalIdx -> "final"
    [] OTHER -> "none"

AdvancingKinds == {"submit-advance", "approve-advance", "publish-normal", "approve-only"}
ReopenKinds == {"approve-reject-reopen"}
FailedKinds == {"submit-fail", "publish-retry-fail", "approve-reject-stay", "change-reject"}

VARIABLES
  runState, current, stageStatus, gatesPassed, revision,
  reqSubj, planSubj, candidateHash, approvedFinalHash,
  reqApproved, planApproved, finalApproved, changeApprovedAt,
  confirmReq, confirmPlan, reconfirm,
  pendingQuestion,
  reconfirmCurrent, reconfirmDone,
  evidenceRev, evidenceSealed, deliverableHash, acceptanceRecorded, publishCommits,
  lastCommit,
  tampered, tamperCurrent, tamperDone

vars == <<
  runState, current, stageStatus, gatesPassed, revision,
  reqSubj, planSubj, candidateHash, approvedFinalHash,
  reqApproved, planApproved, finalApproved, changeApprovedAt,
  confirmReq, confirmPlan, reconfirm,
  pendingQuestion,
  reconfirmCurrent, reconfirmDone,
  evidenceRev, evidenceSealed, deliverableHash, acceptanceRecorded, publishCommits,
  lastCommit,
  tampered, tamperCurrent, tamperDone
>>

-----------------------------------------------------------------------------
(* Derived state *)
-----------------------------------------------------------------------------

DoneStages == {i \in 1..N : stageStatus[i] = "done"}
CurrentStages == {i \in 1..N : stageStatus[i] = "current"}

SubjectOf(i) ==
  CASE i = ReqIdx -> reqSubj
    [] i = ConfirmPlanIdx -> planSubj
    [] i = FinalIdx -> candidateHash
    [] OTHER -> <<reqSubj, planSubj>>

NoQuestion == [present |-> FALSE, gate |-> "none", stage |-> 0, askedHash |-> "none", askedRevision |-> 0]

QGate == pendingQuestion.gate
QStage == pendingQuestion.stage
QHash == pendingQuestion.askedHash
QRev == pendingQuestion.askedRevision

QuestionValid ==
  IF ~pendingQuestion.present
  THEN FALSE
  ELSE
    /\ QRev = revision
    /\ current = QStage
    /\ runState = "active"
    /\ IF QGate = "change"
       THEN reconfirm /= {} /\ QHash = <<reqSubj, planSubj>>
       ELSE reconfirm = {}
            /\ QGate \in {"requirement", "plan", "final"}
            /\ StageKind[QStage] = "approval"
            /\ GateOf(QStage) = QGate
            /\ QHash = SubjectOf(QStage)

ReviseReconfirm ==
  IF confirmReq
  THEN reconfirm \cup {"requirement"} \cup (IF confirmPlan THEN {"plan"} ELSE {})
  ELSE reconfirm

CommitRec(kind, fromCur, toCur, fromRev, gate, decision, qHash, qRev, subjAt,
          gateOK, reconfBefore, reconfAfter, added, candAt) ==
  [kind |-> kind,
   fromCurrent |-> fromCur,
   toCurrent |-> toCur,
   fromRevision |-> fromRev,
   toRevision |-> fromRev + 1,
   gate |-> gate,
   decision |-> decision,
   questionHash |-> qHash,
   questionRevision |-> qRev,
   subjectAtCommit |-> subjAt,
   gateOK |-> gateOK,
   reconfirmBefore |-> reconfBefore,
   reconfirmAfter |-> reconfAfter,
   approvalsAdded |-> added,
   candidateAtCommit |-> candAt]

-----------------------------------------------------------------------------
(* Initial state: run started at revision 1, requirement gate is current *)
-----------------------------------------------------------------------------

Init ==
  /\ runState = "active"
  /\ current = ReqIdx
  /\ stageStatus = [i \in 1..N |-> IF i = ReqIdx THEN "current" ELSE "pending"]
  /\ gatesPassed = {}
  /\ revision = 1
  /\ reqSubj = "R0"
  /\ planSubj = "P0"
  /\ candidateHash = "C0"
  /\ approvedFinalHash = "none"
  /\ reqApproved = {}
  /\ planApproved = {}
  /\ finalApproved = {}
  /\ changeApprovedAt = <<"none", "none">>
  /\ confirmReq = FALSE
  /\ confirmPlan = FALSE
  /\ reconfirm = {}
  /\ pendingQuestion = NoQuestion
  /\ reconfirmCurrent = 0
  /\ reconfirmDone = {}
  /\ evidenceRev = 1
  /\ evidenceSealed = FALSE
  /\ deliverableHash = "none"
  /\ acceptanceRecorded = FALSE
  /\ publishCommits = 0
  /\ lastCommit =
       [kind |-> "init", fromCurrent |-> 0, toCurrent |-> 0,
        fromRevision |-> 0, toRevision |-> 0, gate |-> "none", decision |-> "none",
        questionHash |-> "none", questionRevision |-> 0, subjectAtCommit |-> "none",
        gateOK |-> FALSE, reconfirmBefore |-> {}, reconfirmAfter |-> {},
        approvalsAdded |-> 0, candidateAtCommit |-> "C0"]
  /\ tampered = FALSE
  /\ tamperCurrent = 0
  /\ tamperDone = {}

-----------------------------------------------------------------------------
(* Deterministic gate passing (work / render / verify stages) *)
-----------------------------------------------------------------------------

PassGate(i) ==
  /\ runState = "active"
  /\ current = i
  /\ i \in WorkIdx
  /\ ~tampered
  /\ i \notin gatesPassed
  /\ gatesPassed' = gatesPassed \cup {i}
  /\ UNCHANGED <<runState, current, stageStatus, revision,
                 reqSubj, planSubj, candidateHash, approvedFinalHash,
                 reqApproved, planApproved, finalApproved, changeApprovedAt,
                 confirmReq, confirmPlan, reconfirm, pendingQuestion,
                 reconfirmCurrent, reconfirmDone,
                 evidenceRev, evidenceSealed, deliverableHash, acceptanceRecorded,
                 publishCommits, lastCommit, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* materials_submit: work / render / verify stages only.
   gateOK records whether the deterministic gate had passed at commit time.
   With Bug = "skip-gate" the gate check is dropped: Submit advances anyway.
   Failure commits consume a revision but never move `current`.
   Failure commits also record nothing on an approval stage: Submit is not even
   enabled when an approval gate or the publish stage is current. *)
-----------------------------------------------------------------------------

Submit(np, nc) ==
  /\ runState = "active"
  /\ current \in WorkIdx
  /\ reconfirm = {}
  /\ ~pendingQuestion.present
  /\ revision < MaxRev
  /\ IF tampered
     THEN (* source frozen violation: only a failed attempt may be recorded *)
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ lastCommit' = CommitRec("submit-fail", current, current, revision,
                                  "none", "none", "none", 0, "none", FALSE,
                                  reconfirm, reconfirm, 0, candidateHash)
       /\ UNCHANGED <<runState, current, stageStatus, gatesPassed,
                      reqSubj, planSubj, candidateHash, approvedFinalHash,
                      reqApproved, planApproved, finalApproved, changeApprovedAt,
                      confirmReq, confirmPlan, reconfirm, pendingQuestion,
                      reconfirmCurrent, reconfirmDone, deliverableHash,
                      acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>
     ELSE IF (current \in gatesPassed) \/ (Bug = "skip-gate")
     THEN (* advance exactly one stage *)
       /\ stageStatus' = [stageStatus EXCEPT ![current] = "done", ![current + 1] = "current"]
       /\ current' = current + 1
       /\ planSubj' = IF current = PlanIdx THEN np ELSE planSubj
       /\ candidateHash' = IF current = RenderIdx THEN nc ELSE candidateHash
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ lastCommit' = CommitRec("submit-advance", current, current + 1, revision,
                                  "none", "none", "none", 0, "none",
                                  current \in gatesPassed,
                                  reconfirm, reconfirm, 0,
                                  IF current = RenderIdx THEN nc ELSE candidateHash)
       /\ UNCHANGED <<runState, gatesPassed, reqSubj, approvedFinalHash,
                      reqApproved, planApproved, finalApproved, changeApprovedAt,
                      confirmReq, confirmPlan, reconfirm, pendingQuestion,
                      reconfirmCurrent, reconfirmDone, deliverableHash,
                      acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>
     ELSE (* gate did not pass: failed attempt, current unchanged *)
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ lastCommit' = CommitRec("submit-fail", current, current, revision,
                                  "none", "none", "none", 0, "none", FALSE,
                                  reconfirm, reconfirm, 0, candidateHash)
       /\ UNCHANGED <<runState, current, stageStatus, gatesPassed,
                      reqSubj, planSubj, candidateHash, approvedFinalHash,
                      reqApproved, planApproved, finalApproved, changeApprovedAt,
                      confirmReq, confirmPlan, reconfirm, pendingQuestion,
                      reconfirmCurrent, reconfirmDone, deliverableHash,
                      acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* materials_revise: critical requirement field changed (reqSubj changes).
   If the requirement was confirmed, reconfirm is set (requirement, plus plan
   if plan was confirmed) and confirmations are invalidated. *)
-----------------------------------------------------------------------------

Revise(r) ==
  /\ r \in {"R0", "R1"}
  /\ r /= reqSubj
  /\ runState = "active"
  /\ current <= FinalIdx
  /\ ~tampered
  /\ revision < MaxRev
  /\ reqSubj' = r
  /\ confirmReq' = IF confirmReq THEN FALSE ELSE confirmReq
  /\ confirmPlan' = IF confirmReq /\ confirmPlan THEN FALSE ELSE confirmPlan
  /\ reconfirm' = ReviseReconfirm
  /\ reconfirmCurrent' = IF ReviseReconfirm /= {} THEN current ELSE reconfirmCurrent
  /\ reconfirmDone' = IF ReviseReconfirm /= {} THEN DoneStages ELSE reconfirmDone
  /\ revision' = revision + 1
  /\ evidenceRev' = revision + 1
  /\ evidenceSealed' = FALSE
  /\ lastCommit' = CommitRec("revise", current, current, revision, "change",
                             "none", "none", 0, <<r, planSubj>>, TRUE,
                             reconfirm, ReviseReconfirm, 0, candidateHash)
  /\ UNCHANGED <<runState, current, stageStatus, gatesPassed, planSubj, candidateHash,
                 approvedFinalHash, reqApproved, planApproved, finalApproved,
                 changeApprovedAt, pendingQuestion, deliverableHash,
                 acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* New major/blocking gap whose kind is not in the confirmed gapStrategy.
   Only before the final approval is committed (current <= FinalIdx); after a
   degraded final approve the model assumes no subject-changing reconfirm and
   submit(publish) retries with the recorded approval (boundary, see README). *)
-----------------------------------------------------------------------------

GapMajor ==
  /\ runState = "active"
  /\ current <= FinalIdx
  /\ confirmPlan
  /\ ~tampered
  /\ revision < MaxRev
  /\ reconfirm' = reconfirm \cup {"plan"}
  /\ confirmPlan' = FALSE
  /\ reconfirmCurrent' = current
  /\ reconfirmDone' = DoneStages
  /\ revision' = revision + 1
  /\ evidenceRev' = revision + 1
  /\ evidenceSealed' = FALSE
  /\ lastCommit' = CommitRec("gap-major", current, current, revision, "none",
                             "none", "none", 0, "none", TRUE,
                             reconfirm, reconfirm \cup {"plan"}, 0, candidateHash)
  /\ UNCHANGED <<runState, current, stageStatus, gatesPassed, reqSubj, planSubj,
                 candidateHash, approvedFinalHash, reqApproved, planApproved,
                 finalApproved, changeApprovedAt, confirmReq, pendingQuestion,
                 deliverableHash, acceptanceRecorded, publishCommits, tampered,
                 tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* materials_approve: step 1 (brief lock): build the question and its
   subject hash / expected revision. No state commit, no revision change. *)
-----------------------------------------------------------------------------

AskApproval ==
  /\ runState = "active"
  /\ ~pendingQuestion.present
  /\ ~tampered
  /\ IF reconfirm /= {}
     THEN current <= FinalIdx
          /\ pendingQuestion' =
               [present |-> TRUE, gate |-> "change", stage |-> current,
                askedHash |-> <<reqSubj, planSubj>>, askedRevision |-> revision]
     ELSE StageKind[current] = "approval"
          /\ pendingQuestion' =
               [present |-> TRUE, gate |-> GateOf(current), stage |-> current,
                askedHash |-> SubjectOf(current), askedRevision |-> revision]
  /\ UNCHANGED <<runState, current, stageStatus, gatesPassed, revision,
                 reqSubj, planSubj, candidateHash, approvedFinalHash,
                 reqApproved, planApproved, finalApproved, changeApprovedAt,
                 confirmReq, confirmPlan, reconfirm, reconfirmCurrent, reconfirmDone,
                 evidenceRev, evidenceSealed, deliverableHash, acceptanceRecorded,
                 publishCommits, lastCommit, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* materials_approve: step 3 refusal. The question's revision or subject hash
   (or stage / reconfirm posture) changed while the human was answering:
   STALE_STATE / SUBJECT_CHANGED_DURING_APPROVAL. No record, no advance, no
   revision change; the stale question is dropped. *)
-----------------------------------------------------------------------------

ApproveStale ==
  /\ runState = "active"
  /\ pendingQuestion.present
  /\ ~QuestionValid
  /\ pendingQuestion' = NoQuestion
  /\ UNCHANGED <<runState, current, stageStatus, gatesPassed, revision,
                 reqSubj, planSubj, candidateHash, approvedFinalHash,
                 reqApproved, planApproved, finalApproved, changeApprovedAt,
                 confirmReq, confirmPlan, reconfirm, reconfirmCurrent, reconfirmDone,
                 evidenceRev, evidenceSealed, deliverableHash, acceptanceRecorded,
                 publishCommits, lastCommit, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* materials_approve: human answer to a change (reconfirm) question. *)
-----------------------------------------------------------------------------

ApproveChange(dec) ==
  /\ runState = "active"
  /\ pendingQuestion.present
  /\ QGate = "change"
  /\ QStage = current
  /\ QuestionValid
  /\ ~tampered
  /\ revision < MaxRev
  /\ dec \in {"approve", "reject"}
  /\ IF dec = "approve"
     THEN (* reconfirm cleared only by an approve answer; confirmations updated *)
       /\ reconfirm' = {}
       /\ confirmReq' = (confirmReq \/ ("requirement" \in reconfirm))
       /\ confirmPlan' = (confirmPlan \/ ("plan" \in reconfirm))
       /\ changeApprovedAt' = <<reqSubj, planSubj>>
       /\ pendingQuestion' = NoQuestion
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ lastCommit' = CommitRec("change-approve", current, current, revision, "change",
                                  "approve", QHash, QRev, <<reqSubj, planSubj>>, TRUE,
                                  reconfirm, {}, 0, candidateHash)
       /\ UNCHANGED <<runState, current, stageStatus, gatesPassed, reqSubj, planSubj,
                      candidateHash, approvedFinalHash, reqApproved, planApproved,
                      finalApproved, reconfirmCurrent, reconfirmDone, deliverableHash,
                      acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>
     ELSE (* reject: reconfirm stays pending; no advance *)
       /\ reconfirm' = reconfirm
       /\ confirmReq' = confirmReq
       /\ confirmPlan' = confirmPlan
       /\ changeApprovedAt' = changeApprovedAt
       /\ pendingQuestion' = NoQuestion
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ lastCommit' = CommitRec("change-reject", current, current, revision, "change",
                                  "reject", QHash, QRev, <<reqSubj, planSubj>>, TRUE,
                                  reconfirm, reconfirm, 0, candidateHash)
       /\ UNCHANGED <<runState, current, stageStatus, gatesPassed, reqSubj, planSubj,
                      candidateHash, approvedFinalHash, reqApproved, planApproved,
                      finalApproved, reconfirmCurrent, reconfirmDone, deliverableHash,
                      acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* materials_approve: human answer at the requirement gate.
   approve -> record requirement approve, confirm, advance to plan.
   reject  -> approval record (reject), stage stays current (onReject: stay). *)
-----------------------------------------------------------------------------

ApproveRequirement(dec) ==
  /\ runState = "active"
  /\ current = ReqIdx
  /\ pendingQuestion.present
  /\ QGate = "requirement"
  /\ QStage = ReqIdx
  /\ QuestionValid
  /\ ~tampered
  /\ revision < MaxRev
  /\ dec \in {"approve", "reject"}
  /\ pendingQuestion' = NoQuestion
  /\ IF dec = "approve"
     THEN
       /\ reqApproved' = reqApproved \cup {reqSubj}
       /\ confirmReq' = TRUE
       /\ stageStatus' = [stageStatus EXCEPT ![ReqIdx] = "done", ![PlanIdx] = "current"]
       /\ current' = PlanIdx
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ lastCommit' = CommitRec("approve-advance", ReqIdx, PlanIdx, revision,
                                  "requirement", "approve", QHash, QRev, reqSubj, TRUE,
                                  reconfirm, reconfirm, 1, candidateHash)
       /\ UNCHANGED <<runState, gatesPassed, reqSubj, planSubj, candidateHash, approvedFinalHash,
                      planApproved, finalApproved, changeApprovedAt, confirmPlan,
                      reconfirm, reconfirmCurrent, reconfirmDone, deliverableHash,
                      acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>
     ELSE
       /\ reqApproved' = reqApproved
       /\ confirmReq' = confirmReq
       /\ stageStatus' = stageStatus
       /\ current' = current
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ lastCommit' = CommitRec("approve-reject-stay", ReqIdx, ReqIdx, revision,
                                  "requirement", "reject", QHash, QRev, reqSubj, TRUE,
                                  reconfirm, reconfirm, 0, candidateHash)
       /\ UNCHANGED <<runState, gatesPassed, reqSubj, planSubj, candidateHash, approvedFinalHash,
                      planApproved, finalApproved, changeApprovedAt, confirmPlan,
                      reconfirm, reconfirmCurrent, reconfirmDone, deliverableHash,
                      acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* materials_approve: human answer at the plan gate.
   approve -> record plan approve, confirm, advance to render.
   reject  -> onReject.reopen plan: stages plan..N reset pending, current=plan,
              gates for plan..N cleared, plan confirmation invalidated;
              earlier approvals/records stay. *)
-----------------------------------------------------------------------------

ApprovePlan(dec) ==
  /\ runState = "active"
  /\ current = ConfirmPlanIdx
  /\ pendingQuestion.present
  /\ QGate = "plan"
  /\ QStage = ConfirmPlanIdx
  /\ QuestionValid
  /\ ~tampered
  /\ revision < MaxRev
  /\ dec \in {"approve", "reject"}
  /\ pendingQuestion' = NoQuestion
  /\ IF dec = "approve"
     THEN
       /\ planApproved' = planApproved \cup {planSubj}
       /\ confirmPlan' = TRUE
       /\ stageStatus' = [stageStatus EXCEPT ![ConfirmPlanIdx] = "done", ![RenderIdx] = "current"]
       /\ current' = RenderIdx
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ lastCommit' = CommitRec("approve-advance", ConfirmPlanIdx, RenderIdx, revision,
                                  "plan", "approve", QHash, QRev, planSubj, TRUE,
                                  reconfirm, reconfirm, 1, candidateHash)
       /\ UNCHANGED <<runState, gatesPassed, reqSubj, planSubj, candidateHash, approvedFinalHash,
                      reqApproved, finalApproved, changeApprovedAt, confirmReq,
                      reconfirm, reconfirmCurrent, reconfirmDone, deliverableHash,
                      acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>
     ELSE
       /\ planApproved' = planApproved
       /\ confirmPlan' = FALSE
       /\ stageStatus' = [i \in 1..N |-> IF i < PlanIdx THEN stageStatus[i]
                                         ELSE IF i = PlanIdx THEN "current"
                                         ELSE "pending"]
       /\ current' = PlanIdx
       /\ gatesPassed' = gatesPassed \cap (1..(PlanIdx - 1))
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ lastCommit' = CommitRec("approve-reject-reopen", ConfirmPlanIdx, PlanIdx, revision,
                                  "plan", "reject", QHash, QRev, planSubj, TRUE,
                                  reconfirm, reconfirm, 0, candidateHash)
       /\ UNCHANGED <<runState, reqSubj, planSubj, candidateHash, approvedFinalHash,
                      reqApproved, finalApproved, changeApprovedAt, confirmReq,
                      reconfirm, reconfirmCurrent, reconfirmDone, deliverableHash,
                      acceptanceRecorded, publishCommits, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* materials_approve: human answer at the final approval gate.
   approve & pr      -> SINGLE publishCommit: approval record + final done +
                        publish done + completed + outcome in ONE newState,
                        revision + 1 (no intermediate publish state).
   approve & ~pr     -> failure degradation: approve-only commit, revision + 1,
                        current=publish, active, not published; the approval is
                        recorded once and reused by submit(publish) retry.
   reject            -> onReject.reopen render: stages render..N reset,
                        current=render, final approval invalidated. *)
-----------------------------------------------------------------------------

ApproveFinal(dec, pr) ==
  /\ runState = "active"
  /\ current = FinalIdx
  /\ pendingQuestion.present
  /\ QGate = "final"
  /\ QStage = FinalIdx
  /\ QuestionValid
  /\ ~tampered
  /\ revision < MaxRev
  /\ dec \in {"approve", "reject"}
  /\ pr \in BOOLEAN
  /\ pendingQuestion' = NoQuestion
  /\ IF dec = "approve" /\ pr
     THEN (* T8 / T9 normal path: one publishCommit, revision + 1 *)
       /\ finalApproved' = finalApproved \cup {candidateHash}
       /\ approvedFinalHash' = candidateHash
       /\ stageStatus' = [stageStatus EXCEPT ![FinalIdx] = "done", ![PublishIdx] = "done"]
       /\ current' = PublishIdx
       /\ runState' = "completed"
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = TRUE
       /\ deliverableHash' = candidateHash
       /\ acceptanceRecorded' = TRUE
       /\ publishCommits' = publishCommits + 1
       /\ lastCommit' = CommitRec("publish-normal", FinalIdx, PublishIdx, revision,
                                  "final", "approve", QHash, QRev, candidateHash, TRUE,
                                  reconfirm, reconfirm, 1, candidateHash)
       /\ UNCHANGED <<gatesPassed, reqSubj, planSubj, candidateHash, reqApproved, planApproved,
                      changeApprovedAt, confirmReq, confirmPlan, reconfirm,
                      reconfirmCurrent, reconfirmDone, tampered, tamperCurrent, tamperDone>>
     ELSE IF dec = "approve" /\ ~pr
     THEN (* T8a / T10 degradation: approve-only commit, revision + 1, current=publish *)
       /\ finalApproved' = finalApproved \cup {candidateHash}
       /\ approvedFinalHash' = candidateHash
       /\ stageStatus' = [stageStatus EXCEPT ![FinalIdx] = "done", ![PublishIdx] = "current"]
       /\ current' = PublishIdx
       /\ runState' = "active"
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ deliverableHash' = deliverableHash
       /\ acceptanceRecorded' = acceptanceRecorded
       /\ publishCommits' = publishCommits
       /\ lastCommit' = CommitRec("approve-only", FinalIdx, PublishIdx, revision,
                                  "final", "approve", QHash, QRev, candidateHash, TRUE,
                                  reconfirm, reconfirm, 1, candidateHash)
       /\ UNCHANGED <<gatesPassed, reqSubj, planSubj, candidateHash, reqApproved, planApproved,
                      changeApprovedAt, confirmReq, confirmPlan, reconfirm,
                      reconfirmCurrent, reconfirmDone, tampered, tamperCurrent, tamperDone>>
     ELSE (* reject at final: reopen to render (draft/render segment) *)
       /\ finalApproved' = finalApproved
       /\ approvedFinalHash' = "none"
       /\ stageStatus' = [i \in 1..N |-> IF i < RenderIdx THEN stageStatus[i]
                                         ELSE IF i = RenderIdx THEN "current"
                                         ELSE "pending"]
       /\ current' = RenderIdx
       /\ runState' = "active"
       /\ gatesPassed' = gatesPassed \cap (1..(RenderIdx - 1))
       /\ revision' = revision + 1
       /\ evidenceRev' = revision + 1
       /\ evidenceSealed' = FALSE
       /\ deliverableHash' = deliverableHash
       /\ acceptanceRecorded' = acceptanceRecorded
       /\ publishCommits' = publishCommits
       /\ lastCommit' = CommitRec("approve-reject-reopen", FinalIdx, RenderIdx, revision,
                                  "final", "reject", QHash, QRev, candidateHash, TRUE,
                                  reconfirm, reconfirm, 0, candidateHash)
       /\ UNCHANGED <<reqSubj, planSubj, candidateHash, reqApproved, planApproved,
                      changeApprovedAt, confirmReq, confirmPlan, reconfirm,
                      reconfirmCurrent, reconfirmDone, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* materials_submit(stage=publish): retry after a degraded final approve, or
   after a previous failed retry. Reuses the recorded approval (no new approval
   record: approvalsAdded = 0), never adds a second journal/state write:
   success is ONE publishCommit with revision + 1 -> completed.
   pr is the environment's publish-precondition choice; success also needs the
   current candidate to still equal the approved subject hash. *)
-----------------------------------------------------------------------------

RetryPublish ==
  /\ runState = "active"
  /\ current = PublishIdx
  /\ reconfirm = {}
  /\ ~pendingQuestion.present
  /\ revision < MaxRev
  /\ \E pr \in BOOLEAN :
       IF tampered \/ ~pr \/ candidateHash /= approvedFinalHash
       THEN (* retry failed: record failure, revision + 1, stay at publish *)
         /\ revision' = revision + 1
         /\ evidenceRev' = revision + 1
         /\ evidenceSealed' = FALSE
         /\ lastCommit' = CommitRec("publish-retry-fail", PublishIdx, PublishIdx, revision,
                                    "final", "none", "none", 0, candidateHash, TRUE,
                                    reconfirm, reconfirm, 0, candidateHash)
         /\ UNCHANGED <<runState, current, stageStatus, gatesPassed, reqSubj, planSubj,
                        candidateHash, approvedFinalHash, reqApproved, planApproved,
                        finalApproved, changeApprovedAt, confirmReq, confirmPlan,
                        reconfirm, pendingQuestion, reconfirmCurrent, reconfirmDone,
                        deliverableHash, acceptanceRecorded, publishCommits,
                        tampered, tamperCurrent, tamperDone>>
       ELSE (* T9 retry success: ONE publishCommit, approval reused, rev + 1 *)
         /\ runState' = "completed"
         /\ stageStatus' = [stageStatus EXCEPT ![PublishIdx] = "done"]
         /\ current' = PublishIdx
         /\ revision' = revision + 1
         /\ evidenceRev' = revision + 1
         /\ evidenceSealed' = TRUE
         /\ deliverableHash' = candidateHash
         /\ acceptanceRecorded' = TRUE
         /\ publishCommits' = publishCommits + 1
         /\ lastCommit' = CommitRec("publish-retry", PublishIdx, PublishIdx, revision,
                                    "final", "approve", "none", 0, candidateHash, TRUE,
                                    reconfirm, reconfirm, 0, candidateHash)
         /\ UNCHANGED <<gatesPassed, reqSubj, planSubj, candidateHash, approvedFinalHash,
                        reqApproved, planApproved, finalApproved, changeApprovedAt,
                        confirmReq, confirmPlan, reconfirm, pendingQuestion,
                        reconfirmCurrent, reconfirmDone, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* Environment: source files / frozen manifest changed after start. The
   frozen reference itself never changes; the run can only record failures
   afterwards (never advance, approve or complete). *)
-----------------------------------------------------------------------------

TamperSource ==
  /\ runState = "active"
  /\ ~tampered
  /\ tampered' = TRUE
  /\ tamperCurrent' = current
  /\ tamperDone' = DoneStages
  /\ UNCHANGED <<runState, current, stageStatus, gatesPassed, revision,
                 reqSubj, planSubj, candidateHash, approvedFinalHash,
                 reqApproved, planApproved, finalApproved, changeApprovedAt,
                 confirmReq, confirmPlan, reconfirm, pendingQuestion,
                 reconfirmCurrent, reconfirmDone,
                 evidenceRev, evidenceSealed, deliverableHash, acceptanceRecorded,
                 publishCommits, lastCommit>>

-----------------------------------------------------------------------------
(* Environment: the rendered candidate (or a subject component) is modified
   after a candidate existed, e.g. while the final approval question is
   outstanding. Not a commit: revision is unchanged; a pending question's asked
   hash no longer matches and its answer must be refused (ApproveStale). *)
-----------------------------------------------------------------------------

ChangeCandidate ==
  /\ runState = "active"
  /\ ~tampered
  /\ stageStatus[RenderIdx] = "done"
  /\ candidateHash' = IF candidateHash = "C0" THEN "C1" ELSE "C0"
  /\ UNCHANGED <<runState, current, stageStatus, gatesPassed, revision,
                 reqSubj, planSubj, approvedFinalHash, reqApproved, planApproved,
                 finalApproved, changeApprovedAt, confirmReq, confirmPlan, reconfirm,
                 pendingQuestion, reconfirmCurrent, reconfirmDone,
                 evidenceRev, evidenceSealed, deliverableHash, acceptanceRecorded,
                 publishCommits, lastCommit, tampered, tamperCurrent, tamperDone>>

-----------------------------------------------------------------------------
(* Next *)
-----------------------------------------------------------------------------

Next ==
  \/ \E i \in WorkIdx : PassGate(i)
  \/ \E np \in {"P0", "P1"} : \E nc \in {"C0", "C1"} : Submit(np, nc)
  \/ \E r \in {"R0", "R1"} : Revise(r)
  \/ GapMajor
  \/ AskApproval
  \/ ApproveStale
  \/ \E d \in {"approve", "reject"} : ApproveChange(d)
  \/ \E d \in {"approve", "reject"} : ApproveRequirement(d)
  \/ \E d \in {"approve", "reject"} : ApprovePlan(d)
  \/ \E d \in {"approve", "reject"} : \E pr \in BOOLEAN : ApproveFinal(d, pr)
  \/ RetryPublish
  \/ TamperSource
  \/ ChangeCandidate

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
(* TLA-01: stage control invariants, monotonic current, frozen manifest *)
\* ---------------------------------------------------------------------------

TLA01_UniqueCurrent ==
  IF runState = "active"
  THEN /\ current \in 1..N
       /\ CurrentStages = {current}
       /\ DoneStages = 1..(current - 1)
       /\ \A i \in (current + 1)..N : stageStatus[i] = "pending"
  ELSE /\ runState = "completed"
       /\ current = PublishIdx
       /\ CurrentStages = {}
       /\ DoneStages = 1..N

TLA01_CurrentMonotonic ==
  lastCommit.kind = "init" \/
  ( /\ lastCommit.toCurrent <= lastCommit.fromCurrent + 1
    /\ (lastCommit.kind \in ReopenKinds => lastCommit.toCurrent < lastCommit.fromCurrent)
    /\ (lastCommit.kind \notin ReopenKinds => lastCommit.toCurrent >= lastCommit.fromCurrent) )

TLA01_ManifestFrozen ==
  tampered => (runState = "active" /\ current = tamperCurrent /\ DoneStages = tamperDone)

TLA01_RevisionAdvancesPerCommit ==
  lastCommit.kind = "init" \/ lastCommit.toRevision = lastCommit.fromRevision + 1

TLA01_CompletedIsTerminal ==
  runState = "completed" => lastCommit.kind \in {"publish-normal", "publish-retry"}

\* ---------------------------------------------------------------------------
(* TLA-02: gates before advance, no skip, failures keep current, ordering *)
\* ---------------------------------------------------------------------------

TLA02_GateBeforeAdvance ==
  lastCommit.kind = "submit-advance" => lastCommit.gateOK

TLA02_DoneWorkStagesPassedGate ==
  \A i \in WorkIdx : stageStatus[i] = "done" => i \in gatesPassed

TLA02_NoSkipForward ==
  /\ (lastCommit.kind \in AdvancingKinds => lastCommit.toCurrent = lastCommit.fromCurrent + 1)
  /\ (lastCommit.kind = "publish-retry" => lastCommit.toCurrent = lastCommit.fromCurrent)

TLA02_FailureKeepsCurrent ==
  lastCommit.kind \in FailedKinds =>
    (lastCommit.toCurrent = lastCommit.fromCurrent /\ runState = "active")

TLA02_Ordering ==
  /\ (stageStatus[VerifyIdx] = "done" => stageStatus[RenderIdx] = "done")
  /\ (stageStatus[FinalIdx] = "done" => stageStatus[VerifyIdx] = "done")
  /\ (runState = "completed" => stageStatus[FinalIdx] = "done" /\ approvedFinalHash /= "none")
  /\ (stageStatus[PublishIdx] = "done" => runState = "completed")
  /\ (runState = "completed" => lastCommit.kind \in {"publish-normal", "publish-retry"})

TLA02_DegradeKeepsPublishCurrent ==
  lastCommit.kind = "approve-only" =>
    /\ lastCommit.fromCurrent = FinalIdx
    /\ lastCommit.toCurrent = PublishIdx
    /\ lastCommit.toRevision = revision
    /\ lastCommit.fromRevision + 1 = revision
    /\ lastCommit.approvalsAdded = 1
    /\ runState = "active"
    /\ deliverableHash = "none"
    /\ publishCommits = 0
    /\ approvedFinalHash = lastCommit.candidateAtCommit
    /\ evidenceRev = revision

TLA02_RetryFailureStaysPublish ==
  lastCommit.kind = "publish-retry-fail" =>
    /\ lastCommit.fromCurrent = PublishIdx
    /\ lastCommit.toCurrent = PublishIdx
    /\ lastCommit.toRevision = revision
    /\ lastCommit.approvalsAdded = 0
    /\ runState = "active"
    /\ deliverableHash = "none"
    /\ publishCommits = 0

\* ---------------------------------------------------------------------------
(* TLA-03: completion implies approved candidate + evidence + recorded
   acceptance; the single publish transaction; publish only after approval *)
\* ---------------------------------------------------------------------------

TLA03_CompletedDeliverableEvidence ==
  runState = "completed" =>
    /\ deliverableHash = candidateHash
    /\ candidateHash = approvedFinalHash
    /\ approvedFinalHash \in finalApproved
    /\ evidenceSealed
    /\ evidenceRev = revision
    /\ acceptanceRecorded
    /\ stageStatus[PublishIdx] = "done"

TLA03_DeliverableOnlyWhenCompleted ==
  (deliverableHash /= "none") <=> (runState = "completed")

TLA03_PublishCommitExactlyOnce ==
  publishCommits = IF runState = "completed" THEN 1 ELSE 0

TLA03_SinglePublishTransaction ==
  runState = "completed" =>
    /\ lastCommit.kind \in {"publish-normal", "publish-retry"}
    /\ lastCommit.toRevision = revision
    /\ lastCommit.fromRevision + 1 = revision
    /\ lastCommit.toCurrent = PublishIdx
    /\ evidenceRev = revision
    /\ (lastCommit.kind = "publish-normal" =>
          lastCommit.fromCurrent = FinalIdx
          /\ lastCommit.approvalsAdded = 1
          /\ lastCommit.gate = "final"
          /\ lastCommit.decision = "approve")
    /\ (lastCommit.kind = "publish-retry" =>
          lastCommit.fromCurrent = PublishIdx
          /\ lastCommit.approvalsAdded = 0
          /\ lastCommit.decision = "approve")

TLA03_RetryDoesNotRepeatApproval ==
  lastCommit.kind = "publish-retry" =>
    /\ lastCommit.fromCurrent = PublishIdx
    /\ lastCommit.toCurrent = PublishIdx
    /\ lastCommit.approvalsAdded = 0
    /\ lastCommit.toRevision = revision
    /\ lastCommit.fromRevision + 1 = revision
    /\ lastCommit.questionHash = "none"
    /\ lastCommit.questionRevision = 0

\* ---------------------------------------------------------------------------
(* TLA-06: approval only by a recorded approve bound to subject hash and
   revision; Submit cannot advance approval/publish *)
\* ---------------------------------------------------------------------------

TLA06_ApprovalOnlyByRecordedApprove ==
  /\ (stageStatus[ReqIdx] = "done" => reqApproved /= {})
  /\ (stageStatus[ConfirmPlanIdx] = "done" => planApproved /= {})
  /\ (stageStatus[FinalIdx] = "done" =>
        finalApproved /= {} /\ approvedFinalHash /= "none" /\ approvedFinalHash \in finalApproved)

TLA06_ConfirmationsBoundToApproval ==
  \* requirement confirmation is bound to the requirement subject (a change
  \* approval for the requirement keeps its first component; reworking plan.md
  \* after a requirement-only reconfirm may legitimately change planSubj).
  /\ (confirmReq => reqSubj \in reqApproved \/ changeApprovedAt[1] = reqSubj)
  /\ (confirmPlan => planSubj \in planApproved
                     \/ (changeApprovedAt[1] = reqSubj /\ changeApprovedAt[2] = planSubj))
  /\ (confirmReq => stageStatus[ReqIdx] = "done")
  /\ (confirmPlan => stageStatus[ConfirmPlanIdx] = "done")

TLA06_ApprovalCommitBoundToSubjectRevision ==
  lastCommit.kind \in {"approve-advance", "change-approve", "publish-normal", "approve-only"} =>
    /\ lastCommit.questionRevision = lastCommit.fromRevision
    /\ lastCommit.questionHash = lastCommit.subjectAtCommit

TLA06_ApprovedSubjectRecorded ==
  /\ ((lastCommit.kind = "approve-advance" /\ lastCommit.gate = "requirement") =>
        lastCommit.subjectAtCommit \in reqApproved)
  /\ ((lastCommit.kind = "approve-advance" /\ lastCommit.gate = "plan") =>
        lastCommit.subjectAtCommit \in planApproved)
  /\ (lastCommit.kind = "change-approve" =>
        changeApprovedAt = lastCommit.subjectAtCommit)
  /\ (lastCommit.kind \in {"publish-normal", "approve-only"} =>
        approvedFinalHash = lastCommit.subjectAtCommit
        /\ lastCommit.subjectAtCommit \in finalApproved)

TLA06_SubmitCannotAdvanceApproval ==
  lastCommit.kind = "submit-advance" =>
    /\ lastCommit.fromCurrent \in WorkIdx
    /\ StageKind[lastCommit.fromCurrent] \in {"work", "render", "verify"}

TLA06_FinalApprovalState ==
  /\ (approvedFinalHash /= "none" => approvedFinalHash \in finalApproved)
  /\ (stageStatus[FinalIdx] = "done" => approvedFinalHash /= "none")
  /\ (runState = "completed" => approvedFinalHash = candidateHash)

\* ---------------------------------------------------------------------------
(* TLA-07: reconfirm blocks advance; reject stays or reopens earlier; only an
   approve clears reconfirm *)
\* ---------------------------------------------------------------------------

TLA07_ReconfirmBlocksAdvance ==
  reconfirm /= {} =>
    /\ runState = "active"
    /\ current = reconfirmCurrent
    /\ DoneStages = reconfirmDone

TLA07_ReconfirmClearedOnlyByApprove ==
  (lastCommit.reconfirmBefore /= {} /\ lastCommit.reconfirmAfter = {}) =>
    (lastCommit.kind = "change-approve" /\ lastCommit.decision = "approve")

TLA07_ChangeRejectKeepsReconfirm ==
  lastCommit.kind = "change-reject" =>
    /\ lastCommit.toCurrent = lastCommit.fromCurrent
    /\ lastCommit.reconfirmAfter /= {}
    /\ lastCommit.reconfirmAfter = reconfirm
    /\ lastCommit.reconfirmBefore = lastCommit.reconfirmAfter

TLA07_ChangeApproveClears ==
  lastCommit.kind = "change-approve" =>
    /\ reconfirm = {}
    /\ lastCommit.reconfirmBefore /= {}
    /\ lastCommit.toCurrent = lastCommit.fromCurrent
    /\ lastCommit.decision = "approve"
    /\ lastCommit.subjectAtCommit = <<reqSubj, planSubj>>
    /\ ("requirement" \in lastCommit.reconfirmBefore => confirmReq)
    /\ ("plan" \in lastCommit.reconfirmBefore => confirmPlan)

TLA07_RejectStaysOrReopens ==
  /\ (lastCommit.kind = "approve-reject-stay" =>
        lastCommit.fromCurrent = ReqIdx /\ lastCommit.toCurrent = ReqIdx
        /\ lastCommit.gate = "requirement"
        /\ lastCommit.decision = "reject"
        /\ runState = "active" /\ reconfirm = {})
  /\ (lastCommit.kind = "approve-reject-reopen" =>
        lastCommit.decision = "reject"
        /\ lastCommit.toCurrent < lastCommit.fromCurrent
        /\ runState = "active"
        /\ current = lastCommit.toCurrent
        /\ DoneStages = 1..(lastCommit.toCurrent - 1)
        /\ stageStatus[lastCommit.toCurrent] = "current"
        /\ reconfirm = {}
        /\ ((lastCommit.fromCurrent = ConfirmPlanIdx /\ lastCommit.toCurrent = PlanIdx)
            \/ (lastCommit.fromCurrent = FinalIdx /\ lastCommit.toCurrent = RenderIdx))
        /\ ((lastCommit.fromCurrent = FinalIdx) => approvedFinalHash = "none")
        /\ ((lastCommit.fromCurrent = ConfirmPlanIdx) => confirmPlan = FALSE))

TLA07_ReopenResetsSuffix ==
  lastCommit.kind = "approve-reject-reopen" =>
    \A i \in (lastCommit.toCurrent + 1)..N : stageStatus[i] = "pending"

TLA07_RejectRecordedInLastCommit ==
  lastCommit.kind \in {"approve-reject-stay", "approve-reject-reopen", "change-reject"} =>
    lastCommit.decision = "reject"

\* ---------------------------------------------------------------------------
(* Invariant list for the positive config *)
\* ---------------------------------------------------------------------------

SMInvariants ==
  /\ TLA01_UniqueCurrent
  /\ TLA01_CurrentMonotonic
  /\ TLA01_ManifestFrozen
  /\ TLA01_RevisionAdvancesPerCommit
  /\ TLA01_CompletedIsTerminal
  /\ TLA02_GateBeforeAdvance
  /\ TLA02_DoneWorkStagesPassedGate
  /\ TLA02_NoSkipForward
  /\ TLA02_FailureKeepsCurrent
  /\ TLA02_Ordering
  /\ TLA02_DegradeKeepsPublishCurrent
  /\ TLA02_RetryFailureStaysPublish
  /\ TLA03_CompletedDeliverableEvidence
  /\ TLA03_DeliverableOnlyWhenCompleted
  /\ TLA03_PublishCommitExactlyOnce
  /\ TLA03_SinglePublishTransaction
  /\ TLA03_RetryDoesNotRepeatApproval
  /\ TLA06_ApprovalOnlyByRecordedApprove
  /\ TLA06_ConfirmationsBoundToApproval
  /\ TLA06_ApprovalCommitBoundToSubjectRevision
  /\ TLA06_ApprovedSubjectRecorded
  /\ TLA06_SubmitCannotAdvanceApproval
  /\ TLA06_FinalApprovalState
  /\ TLA07_ReconfirmBlocksAdvance
  /\ TLA07_ReconfirmClearedOnlyByApprove
  /\ TLA07_ChangeRejectKeepsReconfirm
  /\ TLA07_ChangeApproveClears
  /\ TLA07_RejectStaysOrReopens
  /\ TLA07_ReopenResetsSuffix
  /\ TLA07_RejectRecordedInLastCommit

\* ---------------------------------------------------------------------------

====
