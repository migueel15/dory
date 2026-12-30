package harness

import (
	"context"
	"time"
)

// UsageReader groups data obtained from one provider read. Older drivers can
// continue implementing Usage alone.
type UsageReader interface {
	ReadUsage(context.Context, UsageQuery) (UsageReport, error)
}

type ResetRedeemer interface {
	RedeemReset(context.Context, ResetRequest) (ResetOutcome, error)
}

type UsageQuery struct{ IncludeResetDetails bool }

// AccountRef stays on the node. The runtime binds the public revision to the
// account so that an old dialog cannot redeem against a different login.
type UsageReport struct {
	AccountRef string                   `json:"-"`
	Windows    []Window                 `json:"-"`
	Resets     *Reading[ResetInventory] `json:"resets,omitempty"`
	Balance    *Reading[Amount]         `json:"balance,omitempty"`
	Spending   *Reading[CreditSpending] `json:"spending,omitempty"`
	ManageURL  string                   `json:"manage_url,omitempty"`
	CheckedAt  time.Time                `json:"checked_at"`
	Revision   string                   `json:"revision,omitempty"`
	CanRedeem  bool                     `json:"can_redeem,omitempty"`
	Stale      bool                     `json:"stale,omitempty"`
}

// A nil section is unsupported. A missing value is distinct from zero.
type Reading[T any] struct {
	Value     *T        `json:"value,omitempty"`
	CheckedAt time.Time `json:"checked_at"`
	State     string    `json:"state"` // available, unknown, stale, error
}

func AvailableReading[T any](v T) *Reading[T] {
	return &Reading[T]{Value: &v, CheckedAt: time.Now().UTC(), State: "available"}
}

type ResetInventory struct {
	Available int          `json:"available"`
	Items     []QuotaReset `json:"items,omitempty"`
}

type QuotaReset struct {
	ID          string     `json:"id"`
	Title       string     `json:"title,omitempty"`
	Description string     `json:"description,omitempty"`
	Scope       string     `json:"scope,omitempty"`
	Origin      string     `json:"origin,omitempty"`
	Status      string     `json:"status"`
	ExpiresAt   *time.Time `json:"expires_at,omitempty"`
}

type Amount struct {
	Value     string `json:"value"`
	Unit      string `json:"unit"`
	Unlimited bool   `json:"unlimited,omitempty"`
}

type CreditSpending struct {
	Used  *Amount `json:"used,omitempty"`
	Limit *Amount `json:"limit,omitempty"`
}

type ResetRequest struct{ AccountRef, ResetID, IdempotencyKey string }

type ResetOutcome string

const (
	ResetApplied         ResetOutcome = "reset"
	ResetAlreadyRedeemed ResetOutcome = "alreadyRedeemed"
	ResetUnavailable     ResetOutcome = "noCredit"
	ResetNotNeeded       ResetOutcome = "nothingToReset"
)
