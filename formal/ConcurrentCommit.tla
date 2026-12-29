---------------------------- MODULE ConcurrentCommit ----------------------------
(*
  dsh-materials-workflow v0.2 -- concurrency, lock, revision CAS, durable
  commit, crash recovery, single publish transaction, idempotent retry.

  Formalises docs/specs/v0.2.md section 4.3/4.4, section 7.6 TLA-04/TLA-05,
  ADR-0008 and the storage-core lock protocol in src/lock.js (BL-2 fix:
  takeover claim serialisation + under-claim re-read of the current owner, so a
  stale observation can never move a new live holder's lock directory).

  Two phases run in sequence on one bounded run:

  Phase 1 (concurrent writers; lock directory + takeover claim + revision CAS):
    Writers read a snapshot (phase A / outside the lock), then take the run
    lock, re-read the committed revision under the lock and commit only when
    the snapshot revision still matches (CAS). A stale writer is rejected
    without writing. Failure commits and stage semantics are modelled in
    StageMachine.tla; here a successful writer commit always advances `stage`
    by one (an advance) and `rev` by one.

    Lock protocol (ADR-0008 / section 4.3.3, as implemented by src/lock.js):
      * AcquireStart creates the lock directory (mkdir) and is about to write
        owner.json            -> lockOwner=w, ownerRecord="half", wInHalf={w},
                                 lockToken incremented (a fresh lock token).
      * AcquireFinish writes owner.json and enters the critical section
                              -> inCS = inCS + {w}, ownerRecord="valid".
      * Normal acquisition does NOT consult the takeover claim: a new holder N
        may acquire a free lock directory while some slower waiter still holds
        an old observation or even a claim (that is the BL-2 window).
      * ObserveOwner(w): a waiter with a snapshot reads a VALID owner record
        that is provably dead (alive=false, ESRCH), and remembers its token and
        owner: observed[w] = {token, owner}. This is the (potentially stale)
        observation.
      * Claim(w): atomic `mkdir <lockDir>.takeover` -- only one contender can
        hold the claim: claimHolder is a single value; Claim is enabled only
        when claimHolder=0 (EEXIST = claim-busy -> back off, no state change).
      * TakeoverCommit(w): ONLY the claim holder, and ONLY after re-reading the
        CURRENT owner under the claim, may rename the lock directory to a
        unique quarantine: the current record must still be (a) valid,
        (b) the SAME token it originally observed, (c) the same owner, and
        (d) dead. Effect: lockOwner=0, ownerRecord="none", claim released.
      * AbandonTakeover(w): the claim holder re-read shows alive / changed /
        half-written / missing owner -> ABANDON: no rename, release the claim.
        This is the stale-observation protection: if a new owner N acquired
        the lock after the dead owner was cleared, the claim holder's re-read
        sees N (changed token, alive) and leaves N's lock untouched.
      * A stale/empty claim is NEVER auto-broken: if the claim holder crashes
        (Crash while claimHolder=w), claimHolder stays w (stuckClaim ghost) and
        no action can take the claim over. Normal acquisition of a FREE lock
        still works (does not need the claim); a dead lock with a stuck claim
        is stuck -> LOCK_TIMEOUT / manual recovery (safety over availability).
      * Release(w): only the current valid owner that is alive, has finished
        its commit attempt and has NOT lost its lease may release; inCS,
        lockOwner and ownerRecord are updated in one atomic step.
      * Lease loss is observable: DetectLeaseLost(w) fires when a writer is in
        the critical section but no longer owns the lock (lockOwner changed /
        owner record invalid); it sets leaseLost[w]=true (heartbeat /
        assertOwned see the lost token). A writer with leaseLost=true cannot
        Commit or Release; AbandonCS(w) lets it leave the critical section
        without writing. Commit also requires OwnsLock(w) = lockOwner=w &&
        ownerRecord="valid" && !leaseLost[w] (assertOwned before the commit
        point). leaseLost is reset when the writer acquires a new lock.
      * Crash is any stop; alive[w]=FALSE. A dead valid owner may be taken
        over through the claim protocol; a dead half owner leaves the lock
        stuck (manual intervention); a dead claim holder leaves the claim
        stuck (manual intervention; no recursive takeover).

    Bug = "none"            : correct protocol.
    Bug = "no-cas"          : negative control neg-no-cas -- the revision
                              condition is dropped and the newState computed
                              from the stale snapshot is written anyway
                              -> TLA-04 AtMostOneCommitPerRevision /
                                 NoDoubleAdvance fail.
    Bug = "ttl-breaks-live" : negative control neg-ttl-breaks-live -- the old
                              unsafe takeover is restored: a waiter acts on a
                              (possibly stale) dead-owner observation and
                              renames the CURRENT lock directory WITHOUT
                              holding the claim and WITHOUT re-reading the
                              current owner inside the claim (UnsafeStaleTakeover).
                              It can therefore rename a NEW, ALIVE holder N's
                              lock directory (or a half-written one). N stays
                              in its critical section; the unsafe waiter then
                              acquires the now-free lock -> two writers in the
                              critical section -> TLA04_LockMutualExclusion
                              fails. This is exactly the BL-2 stale-observation
                              TOCTOU sequence: dead holder A, new holder N,
                              slow stale waiter C. (The same blind rename also
                              abstracts the old TTL/heartbeat rule that broke a
                              live holder's lock without proof of death.)

  Phase 2 (single engine writer; durable transactions and recovery), enabled
  once all writers are quiescent (stage = Stages, lock free, no claim):
      * ordinary commit: BeginCommit -> [journal write] -> WriteCommitState
        (commit point, rev+1) -> FinishCommit (evidence rebuilt to the new
        revision, idempotency record, delete journal). RecoverCommit rolls
        back (state unchanged) or rolls forward (state authoritative, evidence
        and idempotency repaired) from any crash point.
      * publish transaction (publishCommit): PublishBegin (tmp prepared) ->
        PublishJournal (kind="publish", full target state) -> PublishRename
        (tmp -> dest; dest valid or bad) -> PublishSeal (evidence sealed at
        target revision) -> PublishWriteState (ONLY commit point, rev+1,
        completed) -> PublishFinish (idempotency, delete journal). There is
        exactly one journal, one state write and one publishLog entry.
          - RecoverPublishForward: journal + valid dest => roll forward, never
            judge a valid publish failed (even if state was already written).
          - RecoverPublishRollback: journal + absent/bad dest => delete tmp,
            quarantine a bad dest (not deleted; modelled as dest back to
            absent + quarantineSeen), do NOT complete; if the approval was not
            yet in state (normal path), record it with ONE approve-only commit
            (rev+1, approval=TRUE, still active). A later publish retry reuses
            that approval (no approval record added; rev+1 again).
          - LoseJournal models a lost/corrupt journal after a crash: orphan
            valid dest is rolled forward, orphan bad/absent dest is rolled
            back (with the same approve-only handling).
      * idempotent retry: a transaction with a recorded requestId may only be
        replayed (Replay) -- no second commit/publish entry and no revision
        change. Commit/publish entries carry the requestId; an idempotency key
        is marked done only after its state write has happened, and recovery
        completes the idempotency record from the journal.

  Safety only. Not modelled / documented in formal/README.md:
    * stage-level gates, approvals, reconfirm, reopen (StageMachine.tla);
    * T1 start, T4/T5 VT materialisation/reopen, T14 resume, T16 migrate;
    * RB-3 dataRevisions (ledger/board data writes do not advance
      state.revision) -- not modelled here;
    * "failed attempts also consume a revision" (StageMachine failure commits
      consume revisions; ConcurrentCommit commits are all advancing/approval
      writes);
    * fsync/power-loss durability (assumed: an atomic write that happened is
      visible after a process crash);
    * wall-clock time, real PIDs, hostnames, TTL values (liveness is the
      abstract alive bit; observation/token equality is abstract token id);
    * external corruption of a completed deliverable / journal loss is limited
      to LoseJournal; manual lock-directory / claim deletion and external
      tampering are outside the guarantee (ADR-0008 MF-3).
*)
EXTENDS Naturals, FiniteSets, Sequences, TLC

CONSTANT Bug, Writers, Stages, MaxRev, NumReqs
ASSUME Bug \in {"none", "no-cas", "ttl-breaks-live"}
ASSUME Writers >= 3
ASSUME Stages >= 2
ASSUME MaxRev >= 6
ASSUME NumReqs >= 1

WritersSet == 1..Writers
Reqs == 1..NumReqs

VARIABLES
  alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
  lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
  rev, stage, status, approval, commitLog,
  dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
  idem, publishLog, replaySeen, quarantineSeen, orphan

vars == <<
  alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
  lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
  rev, stage, status, approval, commitLog,
  dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
  idem, publishLog, replaySeen, quarantineSeen, orphan
>>

-----------------------------------------------------------------------------
(* Derived state / helpers *)
-----------------------------------------------------------------------------

NoSnapshot == [present |-> FALSE, rev |-> 0, stage |-> 0]
NoObservation == [present |-> FALSE, token |-> 0, owner |-> 0]
NoJournal == [present |-> FALSE, kind |-> "none", targetRev |-> 0, newStage |-> 0, newApproval |-> FALSE, reqId |-> 0, mode |-> "none"]
NoTakeover ==
  [kind |-> "none", by |-> 0,
   observedToken |-> 0, observedOwner |-> 0,
   currentToken |-> 0, currentOwner |-> 0, currentRecord |-> "invalid",
   currentAlive |-> FALSE, claimHeld |-> FALSE, hadObservation |-> FALSE]

(* Phase 2 may start only when all writers are quiescent: no lock holder, no
   critical-section writer, no half-written owner record, no takeover claim. *)
Quiescent == stage = Stages /\ lockOwner = 0 /\ inCS = {} /\ wInHalf = {} /\ claimHolder = 0

(* A writer owns the lock iff it is the current valid owner and its lease has
   not been observed lost. Commit/Release require this ("assertOwned"). *)
OwnsLock(w) == lockOwner = w /\ ownerRecord = "valid" /\ ~leaseLost[w]

(* The re-read under the claim permits the rename iff the CURRENT owner record
   is still the same valid dead token that was observed. *)
TakeoverRereadMatches(w) ==
  ownerRecord = "valid" /\ lockOwner /= 0
  /\ lockToken = observed[w].token /\ lockOwner = observed[w].owner
  /\ ~alive[lockOwner]

JKind == journal.kind
JTargetRev == journal.targetRev
JNewStage == journal.newStage
JNewApproval == journal.newApproval
JReqId == journal.reqId
JMode == journal.mode

SnapRev(w) == snapshot[w].rev
SnapStage(w) == snapshot[w].stage

Count(rq) ==
  Cardinality({i \in DOMAIN commitLog : commitLog[i].reqId = rq})
  + Cardinality({i \in DOMAIN publishLog : publishLog[i].reqId = rq})

-----------------------------------------------------------------------------
(* Initial state: rev 1, no writers in flight, no lock, no claim, no tx *)
-----------------------------------------------------------------------------

Init ==
  /\ alive = [w \in WritersSet |-> TRUE]
  /\ lockOwner = 0
  /\ ownerRecord = "none"
  /\ inCS = {}
  /\ wInHalf = {}
  /\ snapshot = [w \in WritersSet |-> NoSnapshot]
  /\ outcome = [w \in WritersSet |-> "none"]
  /\ lockToken = 0
  /\ claimHolder = 0
  /\ stuckClaim = 0
  /\ observed = [w \in WritersSet |-> NoObservation]
  /\ leaseLost = [w \in WritersSet |-> FALSE]
  /\ lastTakeover = NoTakeover
  /\ rev = 1
  /\ stage = 0
  /\ status = "active"
  /\ approval = FALSE
  /\ commitLog = <<>>
  /\ dest = "absent"
  /\ destEverValid = FALSE
  /\ tmp = "none"
  /\ pubMode = "none"
  /\ journal = NoJournal
  /\ evidenceRev = 1
  /\ sealed = FALSE
  /\ idem = [r \in 0..NumReqs |-> "none"]
  /\ publishLog = <<>>
  /\ replaySeen = {}
  /\ quarantineSeen = FALSE
  /\ orphan = FALSE

-----------------------------------------------------------------------------
(* Phase 1: writers + lock directory protocol + takeover claim + revision CAS *)
-----------------------------------------------------------------------------

(* Snapshot read outside the lock (phase A). Only possible while stage < Stages
   and rev < MaxRev so the model is finite. *)
ReadSnapshot(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ ~snapshot[w].present
  /\ w \notin inCS
  /\ stage < Stages
  /\ rev < MaxRev
  /\ snapshot' = [snapshot EXCEPT ![w] = [present |-> TRUE, rev |-> rev, stage |-> stage]]
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* Waiter reads the CURRENT owner record during its grace wait and finds a
   valid, same-host, provably dead owner (alive=false). It remembers that
   token/owner as its observation. The observation may become STALE later:
   another waiter may clear the dead lock and a new holder N may acquire. *)
ObserveOwner(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ snapshot[w].present
  /\ w \notin inCS
  /\ w \notin wInHalf
  /\ stage < Stages
  /\ rev < MaxRev
  /\ ownerRecord = "valid"
  /\ lockOwner /= 0
  /\ lockOwner /= w
  /\ ~alive[lockOwner]
  /\ observed' = [observed EXCEPT ![w] = [present |-> TRUE, token |-> lockToken, owner |-> lockOwner]]
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* Atomic takeover claim: mkdir <lockDir>.takeover. claimHolder is a single
   value, so at most one contender wins; a busy claim disables this action
   (EEXIST -> back off). A stale claim is never taken over (see Crash). *)
Claim(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ snapshot[w].present
  /\ observed[w].present
  /\ w \notin inCS
  /\ w \notin wInHalf
  /\ claimHolder = 0
  /\ stage < Stages
  /\ rev < MaxRev
  /\ claimHolder' = w
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* mkdir(lockDir) succeeded; owner.json is being written (not yet visible).
   Normal acquisition does NOT need the claim: a new holder N can acquire a
   free lock while a slow stale waiter still holds an old observation/claim. *)
AcquireStart(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ snapshot[w].present
  /\ w \notin inCS
  /\ w \notin wInHalf
  /\ lockOwner = 0
  /\ ownerRecord = "none"
  /\ claimHolder /= w
  /\ stage < Stages
  /\ rev < MaxRev
  /\ lockOwner' = w
  /\ ownerRecord' = "half"
  /\ wInHalf' = wInHalf \cup {w}
  /\ lockToken' = lockToken + 1
  /\ observed' = [observed EXCEPT ![w] = NoObservation]
  /\ leaseLost' = [leaseLost EXCEPT ![w] = FALSE]
  /\ UNCHANGED <<alive, inCS, snapshot, outcome, claimHolder, stuckClaim, lastTakeover,
                 rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* owner.json write complete; the writer enters the critical section. *)
AcquireFinish(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ w \in wInHalf
  /\ wInHalf' = wInHalf \ {w}
  /\ inCS' = inCS \cup {w}
  /\ ownerRecord' = IF lockOwner = w THEN "valid" ELSE ownerRecord
  /\ UNCHANGED <<alive, lockOwner, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* Takeover under the claim (BL-2): ONLY the claim holder, and ONLY after
   re-reading the CURRENT owner record under the claim, may rename the lock
   directory to a unique quarantine. Enabled only when the current record is
   still the same valid dead token it originally observed. *)
TakeoverCommit(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ observed[w].present
  /\ claimHolder = w
  /\ w \notin inCS
  /\ w \notin wInHalf
  /\ TakeoverRereadMatches(w)
  /\ lockOwner' = 0
  /\ ownerRecord' = "none"
  /\ claimHolder' = 0
  /\ observed' = [observed EXCEPT ![w] = NoObservation]
  /\ lastTakeover' =
       [kind |-> "renamed", by |-> w,
        observedToken |-> observed[w].token, observedOwner |-> observed[w].owner,
        currentToken |-> lockToken, currentOwner |-> lockOwner,
        currentRecord |-> "valid", currentAlive |-> alive[lockOwner],
        claimHeld |-> TRUE, hadObservation |-> TRUE]
  /\ UNCHANGED <<alive, inCS, wInHalf, snapshot, outcome, lockToken, stuckClaim,
                 leaseLost, rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* Under-claim re-read saw alive / changed / half-written / missing owner:
   ABANDON -- do not rename, release the claim. A new live holder N's lock is
   never touched by a stale observer. *)
AbandonTakeover(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ observed[w].present
  /\ claimHolder = w
  /\ w \notin inCS
  /\ w \notin wInHalf
  /\ ~TakeoverRereadMatches(w)
  /\ claimHolder' = 0
  /\ observed' = [observed EXCEPT ![w] = NoObservation]
  /\ lastTakeover' =
       [kind |-> "abandoned", by |-> w,
        observedToken |-> observed[w].token, observedOwner |-> observed[w].owner,
        currentToken |-> (IF ownerRecord = "valid" THEN lockToken ELSE 0),
        currentOwner |-> (IF ownerRecord = "valid" THEN lockOwner ELSE 0),
        currentRecord |-> (IF ownerRecord = "valid" THEN "valid" ELSE "invalid"),
        currentAlive |-> (IF ownerRecord = "valid" THEN alive[lockOwner] ELSE FALSE),
        claimHeld |-> TRUE, hadObservation |-> TRUE]
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, stuckClaim, leaseLost, rev, stage, status,
                 approval, commitLog, dest, destEverValid, tmp, pubMode, journal,
                 evidenceRev, sealed, idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* NEGATIVE CONTROL ONLY (Bug="ttl-breaks-live"): old unsafe takeover. A waiter
   acts on its (possibly stale) dead-owner observation and blindly renames the
   CURRENT lock directory and takes the lock WITHOUT holding the takeover claim
   and WITHOUT re-reading the current owner first (stale-observation TOCTOU /
   old TTL break of a live lock). Enabled only when the observation is stale
   relative to the current lock state (owner changed / alive / half / missing):
   the blind break can move a NEW live holder N's lock directory. N remains in
   its critical section (inCS is not modified), and the unsafe waiter writes
   its own owner record / token and enters the critical section in the same
   atomic step -> two writers in the critical section. This is the whole
   injected bug for neg-ttl-breaks-live. *)
UnsafeStaleTakeover(w) ==
  /\ Bug = "ttl-breaks-live"
  /\ w \in WritersSet
  /\ alive[w]
  /\ snapshot[w].present
  /\ observed[w].present
  /\ w \notin inCS
  /\ w \notin wInHalf
  /\ lockOwner /= 0
  /\ lockOwner /= w
  /\ ~TakeoverRereadMatches(w)
  /\ stage < Stages
  /\ rev < MaxRev
  /\ lockOwner' = w
  /\ ownerRecord' = "valid"
  /\ lockToken' = lockToken + 1
  /\ inCS' = inCS \cup {w}
  /\ observed' = [observed EXCEPT ![w] = NoObservation]
  /\ lastTakeover' =
       [kind |-> "unsafe-stale", by |-> w,
        observedToken |-> observed[w].token, observedOwner |-> observed[w].owner,
        currentToken |-> lockToken, currentOwner |-> lockOwner,
        currentRecord |-> (IF ownerRecord = "valid" THEN "valid" ELSE "invalid"),
        currentAlive |-> (IF ownerRecord = "valid" THEN alive[lockOwner] ELSE FALSE),
        claimHeld |-> (claimHolder = w), hadObservation |-> TRUE]
  /\ UNCHANGED <<alive, wInHalf, snapshot, outcome, claimHolder,
                 stuckClaim, leaseLost, rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* Process crash: the process stops; an existing lock directory / owner record
   stays on disk. A crashed claim holder leaves its claim behind: stuckClaim
   records that the claim is stale and is NEVER auto-broken (no action clears
   claimHolder while the holder is dead). *)
Crash(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ (w \in inCS \/ w \in wInHalf \/ snapshot[w].present \/ observed[w].present \/ claimHolder = w)
  /\ alive' = [alive EXCEPT ![w] = FALSE]
  /\ inCS' = inCS \ {w}
  /\ wInHalf' = wInHalf \ {w}
  /\ snapshot' = [snapshot EXCEPT ![w] = NoSnapshot]
  /\ outcome' = [outcome EXCEPT ![w] = "none"]
  /\ observed' = [observed EXCEPT ![w] = NoObservation]
  /\ stuckClaim' = (IF claimHolder = w THEN w ELSE stuckClaim)
  /\ UNCHANGED <<lockOwner, ownerRecord, lockToken, claimHolder, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* Heartbeat / assertOwned notice that a writer in the critical section no
   longer owns the lock (token mismatch or vanished lock directory): the lease
   loss is observable as leaseLost[w]=true. Positive runs never reach this. *)
DetectLeaseLost(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ w \in inCS
  /\ ~(lockOwner = w /\ ownerRecord = "valid")
  /\ ~leaseLost[w]
  /\ leaseLost' = [leaseLost EXCEPT ![w] = TRUE]
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, lastTakeover,
                 rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* A writer that observed its lease lost aborts the critical section without
   writing (it can no longer Commit/Release; assertOwned would throw). *)
AbandonCS(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ w \in inCS
  /\ leaseLost[w]
  /\ inCS' = inCS \ {w}
  /\ snapshot' = [snapshot EXCEPT ![w] = NoSnapshot]
  /\ outcome' = [outcome EXCEPT ![w] = "none"]
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, wInHalf, lockToken, claimHolder,
                 stuckClaim, observed, leaseLost, lastTakeover, rev, stage, status,
                 approval, commitLog, dest, destEverValid, tmp, pubMode, journal,
                 evidenceRev, sealed, idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* Commit under the lock. The writer must still own the lock (assertOwned:
   lockOwner=w, valid owner record, lease not lost). Correct protocol: re-read
   the committed revision; commit only if it still equals the snapshot revision
   (CAS), otherwise reject without writing (STALE_STATE).
   Bug = "no-cas": skip the revision check and write the newState computed
   from the stale snapshot. *)
Commit(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ w \in inCS
  /\ snapshot[w].present
  /\ outcome[w] = "none"    \* one commit attempt per lock hold / snapshot
  /\ rev < MaxRev
  /\ OwnsLock(w)
  /\ IF Bug = "no-cas" /\ SnapRev(w) < MaxRev
     THEN
       /\ rev' = SnapRev(w) + 1
       /\ stage' = SnapStage(w) + 1
       /\ commitLog' = Append(commitLog,
            [writer |-> w, baseRev |-> SnapRev(w), newRev |-> SnapRev(w) + 1,
             advanced |-> TRUE, reqId |-> 0, fenced |-> FALSE])
       /\ outcome' = [outcome EXCEPT ![w] = "committed"]
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      status, approval, dest, destEverValid, tmp, pubMode, journal,
                      evidenceRev, sealed, idem, publishLog, replaySeen,
                      quarantineSeen, orphan>>
     ELSE IF rev = SnapRev(w) /\ stage < Stages
     THEN
       /\ rev' = rev + 1
       /\ stage' = stage + 1
       /\ commitLog' = Append(commitLog,
            [writer |-> w, baseRev |-> rev, newRev |-> rev + 1,
             advanced |-> TRUE, reqId |-> 0, fenced |-> TRUE])
       /\ outcome' = [outcome EXCEPT ![w] = "committed"]
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      status, approval, dest, destEverValid, tmp, pubMode, journal,
                      evidenceRev, sealed, idem, publishLog, replaySeen,
                      quarantineSeen, orphan>>
     ELSE
       /\ outcome' = [outcome EXCEPT ![w] = "stale"]
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot,
                      rev, stage, status, approval, commitLog,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                      idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* Release via unique-quarantine rename: only the current valid owner that is
   alive, has finished its commit attempt and has not lost its lease may
   release; inCS, lockOwner and ownerRecord are updated in one atomic step. *)
Release(w) ==
  /\ w \in WritersSet
  /\ alive[w]
  /\ w \in inCS
  /\ lockOwner = w
  /\ ownerRecord = "valid"
  /\ ~leaseLost[w]
  /\ outcome[w] /= "none"
  /\ inCS' = inCS \ {w}
  /\ lockOwner' = 0
  /\ ownerRecord' = "none"
  /\ snapshot' = [snapshot EXCEPT ![w] = NoSnapshot]
  /\ outcome' = [outcome EXCEPT ![w] = "none"]
  /\ UNCHANGED <<alive, wInHalf, lockToken, claimHolder, stuckClaim, observed,
                 leaseLost, lastTakeover, rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, journal, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

-----------------------------------------------------------------------------
(* Phase 2: engine commits, single publish transaction, recovery, idempotency *)
-----------------------------------------------------------------------------

BeginCommit(rq) ==
  /\ Quiescent
  /\ orphan = FALSE
  /\ ~journal.present
  /\ tmp = "none"
  /\ pubMode = "none"
  /\ status = "active"
  /\ dest = "absent"
  /\ rev < MaxRev
  /\ rq \in 0..NumReqs
  /\ (rq = 0 \/ idem[rq] = "none")
  /\ journal' =
       [present |-> TRUE, kind |-> "commit", targetRev |-> rev + 1, newStage |-> stage,
        newApproval |-> approval, reqId |-> rq, mode |-> "none"]
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog,
                 dest, destEverValid, tmp, pubMode, evidenceRev, sealed,
                 idem, publishLog, replaySeen, quarantineSeen, orphan>>

(* The single commit point of an ordinary control-plane commit. *)
WriteCommitState ==
  /\ JKind = "commit"
  /\ rev < JTargetRev
  /\ rev' = JTargetRev
  /\ stage' = JNewStage
  /\ approval' = JNewApproval
  /\ commitLog' = Append(commitLog,
       [writer |-> 0, baseRev |-> rev, newRev |-> JTargetRev,
        advanced |-> FALSE, reqId |-> JReqId, fenced |-> TRUE])
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 status, dest, destEverValid, tmp, pubMode, journal, evidenceRev,
                 sealed, idem, publishLog, replaySeen, quarantineSeen, orphan>>

FinishCommit ==
  /\ JKind = "commit"
  /\ rev = JTargetRev
  /\ evidenceRev' = rev
  /\ sealed' = FALSE
  /\ idem' = IF JReqId = 0 THEN idem ELSE [idem EXCEPT ![JReqId] = "done"]
  /\ journal' = NoJournal
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog, dest, destEverValid,
                 tmp, pubMode, publishLog, replaySeen, quarantineSeen, orphan>>

(* Recovery of a pending commit journal:
   rev < target  -> roll back: delete journal, state unchanged;
   rev >= target -> roll forward: state is authoritative, rebuild evidence,
                    fill idempotency, delete journal. *)
RecoverCommit ==
  /\ JKind = "commit"
  /\ IF rev < JTargetRev
     THEN
       /\ journal' = NoJournal
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      rev, stage, status, approval, commitLog, dest, destEverValid,
                      tmp, pubMode, evidenceRev, sealed, idem, publishLog,
                      replaySeen, quarantineSeen, orphan>>
     ELSE
       /\ evidenceRev' = rev
       /\ sealed' = FALSE
       /\ idem' = IF JReqId = 0 THEN idem ELSE [idem EXCEPT ![JReqId] = "done"]
       /\ journal' = NoJournal
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      rev, stage, status, approval, commitLog, dest, destEverValid,
                      tmp, pubMode, publishLog, replaySeen, quarantineSeen, orphan>>

(* Prepare the publish transaction: tmp artifact prepared; mode "normal" is
   the approve(final) path (approval not yet in state), "retry" is the
   submit(publish) path after a degraded approve-only commit. *)
PublishBegin(mode) ==
  /\ Quiescent
  /\ orphan = FALSE
  /\ ~journal.present
  /\ tmp = "none"
  /\ status = "active"
  /\ dest = "absent"
  /\ rev < MaxRev
  /\ evidenceRev = rev
  /\ ~sealed
  /\ mode \in {"normal", "retry"}
  /\ (mode = "normal" => ~approval)
  /\ (mode = "retry" => approval)
  /\ tmp' = "ready"
  /\ pubMode' = mode
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog, dest, destEverValid,
                 journal, evidenceRev, sealed, idem, publishLog, replaySeen,
                 quarantineSeen, orphan>>

(* Write the single publish journal (self-contained target state + requestId). *)
PublishJournal(rq) ==
  /\ tmp = "ready"
  /\ pubMode /= "none"
  /\ ~journal.present
  /\ orphan = FALSE
  /\ rev < MaxRev
  /\ rq \in 0..NumReqs
  /\ (rq = 0 \/ idem[rq] = "none")
  /\ journal' =
       [present |-> TRUE, kind |-> "publish", targetRev |-> rev + 1, newStage |-> stage,
        newApproval |-> TRUE, reqId |-> rq, mode |-> pubMode]
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog, dest, destEverValid,
                 tmp, pubMode, evidenceRev, sealed, idem, publishLog, replaySeen,
                 quarantineSeen, orphan>>

(* Atomically rename tmp -> dest. ok=FALSE models a destination that does not
   match the recorded file hashes (to be quarantined by recovery). *)
PublishRename(ok) ==
  /\ JKind = "publish"
  /\ dest = "absent"
  /\ tmp = "ready"
  /\ ok \in BOOLEAN
  /\ tmp' = "none"
  /\ dest' = IF ok THEN "valid" ELSE "bad"
  /\ destEverValid' = (destEverValid \/ ok)
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog, pubMode, journal,
                 evidenceRev, sealed, idem, publishLog, replaySeen,
                 quarantineSeen, orphan>>

(* Seal evidence at the target revision (generatedFromRevision = targetRev). *)
PublishSeal ==
  /\ JKind = "publish"
  /\ dest = "valid"
  /\ tmp = "none"
  /\ ~(evidenceRev = JTargetRev /\ sealed)
  /\ evidenceRev' = JTargetRev
  /\ sealed' = TRUE
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog, dest, destEverValid,
                 tmp, pubMode, journal, idem, publishLog, replaySeen,
                 quarantineSeen, orphan>>

(* The ONLY state commit point of publishCommit: completed, rev+1, evidence
   sealed at the same final revision, approval carried in the same newState. *)
PublishWriteState ==
  /\ JKind = "publish"
  /\ dest = "valid"
  /\ sealed
  /\ evidenceRev = JTargetRev
  /\ rev < JTargetRev
  /\ rev' = JTargetRev
  /\ stage' = JNewStage
  /\ approval' = JNewApproval
  /\ status' = "completed"
  /\ publishLog' = Append(publishLog,
       [writer |-> 0, reqId |-> JReqId, targetRev |-> JTargetRev])
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 commitLog, dest, destEverValid, tmp, pubMode, journal, evidenceRev,
                 sealed, idem, replaySeen, quarantineSeen, orphan>>

PublishFinish ==
  /\ JKind = "publish"
  /\ dest = "valid"
  /\ rev = JTargetRev
  /\ sealed
  /\ evidenceRev = JTargetRev
  /\ idem' = IF JReqId = 0 THEN idem ELSE [idem EXCEPT ![JReqId] = "done"]
  /\ journal' = NoJournal
  /\ pubMode' = "none"
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog, dest, destEverValid,
                 tmp, evidenceRev, sealed, publishLog, replaySeen, quarantineSeen,
                 orphan>>

(* Roll forward a publish journal whose dest is valid. Idempotent: works
   whether or not the state write already happened; never judges it failed. *)
RecoverPublishForward ==
  /\ JKind = "publish"
  /\ dest = "valid"
  /\ IF rev < JTargetRev
     THEN
       /\ rev' = JTargetRev
       /\ stage' = JNewStage
       /\ approval' = JNewApproval
       /\ status' = "completed"
       /\ publishLog' = Append(publishLog,
            [writer |-> 0, reqId |-> JReqId, targetRev |-> JTargetRev])
       /\ evidenceRev' = JTargetRev
       /\ sealed' = TRUE
       /\ idem' = IF JReqId = 0 THEN idem ELSE [idem EXCEPT ![JReqId] = "done"]
       /\ journal' = NoJournal
       /\ tmp' = "none"
       /\ pubMode' = "none"
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      commitLog, dest, destEverValid, replaySeen, quarantineSeen, orphan>>
     ELSE
       /\ rev' = rev
       /\ stage' = stage
       /\ approval' = approval
       /\ status' = status
       /\ publishLog' = publishLog
       /\ evidenceRev' = JTargetRev
       /\ sealed' = TRUE
       /\ idem' = IF JReqId = 0 THEN idem ELSE [idem EXCEPT ![JReqId] = "done"]
       /\ journal' = NoJournal
       /\ tmp' = "none"
       /\ pubMode' = "none"
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      commitLog, dest, destEverValid, replaySeen, quarantineSeen, orphan>>

(* Roll back a publish journal whose dest is absent or bad:
   - a bad dest is quarantined (moved aside, not deleted; here dest -> absent
     with quarantineSeen recording it);
   - state is NOT completed;
   - if the approval was not yet in state, record it with ONE approve-only
     commit (rev+1, approval=TRUE, still active); if it was already in state
     (retry mode), keep it and the revision unchanged. *)
RecoverPublishRollback ==
  /\ JKind = "publish"
  /\ dest /= "valid"
  /\ dest' = "absent"
  /\ quarantineSeen' = (quarantineSeen \/ (dest = "bad"))
  /\ tmp' = "none"
  /\ pubMode' = "none"
  /\ journal' = NoJournal
  /\ IF approval = FALSE
     THEN
       /\ rev' = JTargetRev
       /\ approval' = TRUE
       /\ status' = "active"
       /\ stage' = stage
       /\ evidenceRev' = JTargetRev
       /\ sealed' = FALSE
       /\ commitLog' = Append(commitLog,
            [writer |-> 0, baseRev |-> rev, newRev |-> JTargetRev,
             advanced |-> FALSE, reqId |-> 0, fenced |-> TRUE])
       /\ publishLog' = publishLog
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      destEverValid, idem, replaySeen, orphan>>
     ELSE
       /\ rev' = rev
       /\ approval' = approval
       /\ status' = "active"
       /\ stage' = stage
       /\ evidenceRev' = rev
       /\ sealed' = FALSE
       /\ commitLog' = commitLog
       /\ publishLog' = publishLog
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      destEverValid, idem, replaySeen, orphan>>

(* Journal lost/corrupted after a crash (only publish journals are modelled).
   An orphan valid dest with no journal is recovered by roll-forward below. *)
LoseJournal ==
  /\ JKind = "publish"
  /\ journal' = NoJournal
  /\ orphan' = TRUE
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog, dest, destEverValid,
                 tmp, pubMode, evidenceRev, sealed, idem, publishLog, replaySeen,
                 quarantineSeen>>

(* No journal, valid dest, state not completed: roll forward (valid publish
   must not be lost). require rev < MaxRev so the revision stays bounded. *)
RecoverOrphanValid ==
  /\ orphan = TRUE
  /\ ~journal.present
  /\ status = "active"
  /\ dest = "valid"
  /\ tmp = "none"
  /\ rev < MaxRev
  /\ rev' = rev + 1
  /\ approval' = TRUE
  /\ status' = "completed"
  /\ stage' = stage
  /\ evidenceRev' = rev + 1
  /\ sealed' = TRUE
  /\ publishLog' = Append(publishLog,
       [writer |-> 0, reqId |-> 0, targetRev |-> rev + 1])
  /\ orphan' = FALSE
  /\ pubMode' = "none"
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 commitLog, dest, destEverValid, tmp, journal, idem, replaySeen,
                 quarantineSeen>>

(* No journal, dest absent or bad, state not completed: quarantine a bad dest,
   do not complete; record the approval with one approve-only commit if it was
   not yet in state. *)
RecoverOrphanNoPublish ==
  /\ orphan = TRUE
  /\ ~journal.present
  /\ status = "active"
  /\ dest /= "valid"
  /\ rev < MaxRev
  /\ dest' = "absent"
  /\ quarantineSeen' = (quarantineSeen \/ (dest = "bad"))
  /\ tmp' = "none"
  /\ pubMode' = "none"
  /\ orphan' = FALSE
  /\ IF approval = FALSE
     THEN
       /\ rev' = rev + 1
       /\ approval' = TRUE
       /\ status' = "active"
       /\ stage' = stage
       /\ evidenceRev' = rev + 1
       /\ sealed' = FALSE
       /\ commitLog' = Append(commitLog,
            [writer |-> 0, baseRev |-> rev, newRev |-> rev + 1,
             advanced |-> FALSE, reqId |-> 0, fenced |-> TRUE])
       /\ publishLog' = publishLog
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      destEverValid, journal, idem, replaySeen>>
     ELSE
       /\ rev' = rev
       /\ approval' = approval
       /\ status' = "active"
       /\ stage' = stage
       /\ evidenceRev' = rev
       /\ sealed' = FALSE
       /\ commitLog' = commitLog
       /\ publishLog' = publishLog
       /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                      lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                      destEverValid, journal, idem, replaySeen>>

(* Idempotent retry: requestId already recorded -> replay only; no commit, no
   publish write, no revision change. replaySeen is an observation ghost. *)
Replay(rq) ==
  /\ rq \in Reqs
  /\ idem[rq] = "done"
  /\ ~journal.present
  /\ tmp = "none"
  /\ replaySeen' = replaySeen \cup {rq}
  /\ UNCHANGED <<alive, lockOwner, ownerRecord, inCS, wInHalf, snapshot, outcome,
                 lockToken, claimHolder, stuckClaim, observed, leaseLost, lastTakeover,
                 rev, stage, status, approval, commitLog, dest, destEverValid,
                 tmp, pubMode, journal, evidenceRev, sealed, idem, publishLog,
                 quarantineSeen, orphan>>

-----------------------------------------------------------------------------
(* Next *)
-----------------------------------------------------------------------------

Next ==
  \/ \E w \in WritersSet : ReadSnapshot(w)
  \/ \E w \in WritersSet : ObserveOwner(w)
  \/ \E w \in WritersSet : Claim(w)
  \/ \E w \in WritersSet : AcquireStart(w)
  \/ \E w \in WritersSet : AcquireFinish(w)
  \/ \E w \in WritersSet : TakeoverCommit(w)
  \/ \E w \in WritersSet : AbandonTakeover(w)
  \/ \E w \in WritersSet : UnsafeStaleTakeover(w)
  \/ \E w \in WritersSet : Commit(w)
  \/ \E w \in WritersSet : Release(w)
  \/ \E w \in WritersSet : DetectLeaseLost(w)
  \/ \E w \in WritersSet : AbandonCS(w)
  \/ \E w \in WritersSet : Crash(w)
  \/ \E rq \in 0..NumReqs : BeginCommit(rq)
  \/ \E mode \in {"normal", "retry"} : PublishBegin(mode)
  \/ \E rq \in 0..NumReqs : PublishJournal(rq)
  \/ \E ok \in BOOLEAN : PublishRename(ok)
  \/ WriteCommitState
  \/ FinishCommit
  \/ RecoverCommit
  \/ PublishSeal
  \/ PublishWriteState
  \/ PublishFinish
  \/ RecoverPublishForward
  \/ RecoverPublishRollback
  \/ RecoverOrphanValid
  \/ RecoverOrphanNoPublish
  \/ LoseJournal
  \/ \E rq \in Reqs : Replay(rq)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
(* TLA-04: lock mutual exclusion, takeover claim / stale observation, fencing,
   revision CAS, no double advance, observable lease loss *)
\* ---------------------------------------------------------------------------

TLA04_LockMutualExclusion ==
  Cardinality(inCS) <= 1

TLA04_InCSOwnsLock ==
  \A w \in inCS : lockOwner = w

TLA04_InCSAliveValid ==
  \A w \in inCS : alive[w] /\ ownerRecord = "valid"

TLA04_InCSNotLost ==
  \A w \in inCS : ~leaseLost[w]

TLA04_LeaseLossObservable ==
  \A w \in WritersSet :
    leaseLost[w] => ~(lockOwner = w /\ ownerRecord = "valid")

(* BL-2: a takeover rename is only ever performed under a held claim and only
   when the under-claim re-read still shows the SAME valid dead token that was
   observed. The ghost `lastTakeover` records what the claim holder saw at the
   moment of the rename/abandon decision. *)
TLA04_TakeoverOnlyClaimHolder ==
  lastTakeover.kind = "renamed" => lastTakeover.claimHeld

TLA04_TakeoverOnlyObservedDeadToken ==
  lastTakeover.kind = "renamed" =>
    ( lastTakeover.currentRecord = "valid"
      /\ lastTakeover.currentToken = lastTakeover.observedToken
      /\ lastTakeover.currentOwner = lastTakeover.observedOwner
      /\ ~lastTakeover.currentAlive )

TLA04_AbandonOnStaleObservation ==
  lastTakeover.kind = "abandoned" =>
    ~( lastTakeover.currentRecord = "valid"
       /\ lastTakeover.currentToken = lastTakeover.observedToken
       /\ lastTakeover.currentOwner = lastTakeover.observedOwner
       /\ ~lastTakeover.currentAlive )

(* A claim whose holder died is never broken: stuckClaim keeps naming the dead
   holder and claimHolder is never reassigned. *)
TLA04_StaleClaimNotBroken ==
  stuckClaim /= 0 => (claimHolder = stuckClaim /\ ~alive[stuckClaim])

TLA04_NoUnsafeTakeover ==
  lastTakeover.kind /= "unsafe-stale"

TLA04_CommitFenced ==
  \A i \in DOMAIN commitLog : commitLog[i].fenced

TLA04_AtMostOneCommitPerRevision ==
  \A r \in 1..MaxRev :
    Cardinality({i \in DOMAIN commitLog : commitLog[i].baseRev = r}) <= 1

TLA04_NoDoubleAdvance ==
  stage = Cardinality({i \in DOMAIN commitLog : commitLog[i].advanced})

TLA04_StaleWriterRejected ==
  \A w \in WritersSet :
    outcome[w] = "stale" =>
      /\ snapshot[w].present
      /\ snapshot[w].rev < rev
      /\ \A i \in DOMAIN commitLog :
           ~(commitLog[i].writer = w /\ commitLog[i].baseRev = snapshot[w].rev)

\* ---------------------------------------------------------------------------
(* TLA-05: crash keeps the last commit / safe roll-forward, single publish
   transaction, uncommitted artifacts not recorded, evidence consistency,
   idempotent retry has no double effect *)
\* ---------------------------------------------------------------------------

TLA05_CrashKeepsLastCommit ==
  journal.present =>
    (rev = journal.targetRev - 1 \/ rev = journal.targetRev)

TLA05_RevisionAccounting ==
  rev = 1 + Len(commitLog) + Len(publishLog)

TLA05_PublishRollForward ==
  (dest = "valid" /\ ~journal.present /\ ~orphan) =>
    (status = "completed" /\ approval /\ Len(publishLog) = 1)

TLA05_ValidPublishNotDiscarded ==
  destEverValid => dest = "valid"

TLA05_SinglePublishStateWrite ==
  Len(publishLog) = IF status = "completed" THEN 1 ELSE 0

TLA05_UncommittedArtifactsNotRecorded ==
  /\ (status = "completed" =>
        (dest = "valid" /\ approval /\ sealed /\ evidenceRev = rev
         /\ Len(publishLog) = 1))
  /\ (dest /= "valid" => status = "active")

TLA05_EvidenceConsistent ==
  /\ (status = "completed" => (sealed /\ evidenceRev = rev))
  /\ evidenceRev <= rev + 1
  /\ (sealed => evidenceRev >= rev)

TLA05_IdempotentRetryNoDoubleEffect ==
  \A rq \in Reqs :
    /\ Count(rq) <= 1
    /\ (idem[rq] = "done" => Count(rq) = 1)
    /\ (rq \in replaySeen => (idem[rq] = "done" /\ Count(rq) = 1))

\* ---------------------------------------------------------------------------
(* Invariant list for the positive config *)
\* ---------------------------------------------------------------------------

CCInvariants ==
  /\ TLA04_LockMutualExclusion
  /\ TLA04_InCSOwnsLock
  /\ TLA04_InCSAliveValid
  /\ TLA04_InCSNotLost
  /\ TLA04_LeaseLossObservable
  /\ TLA04_TakeoverOnlyClaimHolder
  /\ TLA04_TakeoverOnlyObservedDeadToken
  /\ TLA04_AbandonOnStaleObservation
  /\ TLA04_StaleClaimNotBroken
  /\ TLA04_NoUnsafeTakeover
  /\ TLA04_CommitFenced
  /\ TLA04_AtMostOneCommitPerRevision
  /\ TLA04_NoDoubleAdvance
  /\ TLA04_StaleWriterRejected
  /\ TLA05_CrashKeepsLastCommit
  /\ TLA05_RevisionAccounting
  /\ TLA05_PublishRollForward
  /\ TLA05_ValidPublishNotDiscarded
  /\ TLA05_SinglePublishStateWrite
  /\ TLA05_UncommittedArtifactsNotRecorded
  /\ TLA05_EvidenceConsistent
  /\ TLA05_IdempotentRetryNoDoubleEffect

\* ---------------------------------------------------------------------------
====
