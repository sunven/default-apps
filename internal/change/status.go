package change

// Durable batch item statuses. Writers and record validation share these, so a
// new outcome cannot pass one side and fail recovery.
const (
	itemQueued      = "queued"
	itemWaiting     = "waiting"
	itemUnknown     = "unknown"
	itemConfirmed   = "confirmed"
	itemUnchanged   = "unchanged"
	itemFailed      = "failed"
	itemChanged     = "changed"
	itemUnavailable = "unavailable"
)

const (
	batchRunning   = "running"
	batchWaiting   = "waiting"
	batchPaused    = "paused"
	batchStopped   = "stopped"
	batchCompleted = "completed"
	batchRecovered = "recovered"
)

const (
	phaseAccepted  = "accepted"
	phaseSubmitted = "submitted"
	phaseCompleted = "completed"
	phaseResolved  = "resolved"
	phaseRecovered = "recovered"
)

const (
	readbackPending = "pending"
	readbackValid   = "valid"
	readbackFailed  = "failed"
	readbackUnknown = "unknown"
)
