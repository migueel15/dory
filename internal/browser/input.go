package browser

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/migueel15/dory/internal/i18n"
)

// inputTimeout is how long a page may take to acknowledge one input event.
var inputTimeout = 10 * time.Second

// input sends one mouse, touch or keyboard event. Chromium answers when the
// page handles it, which a hidden or busy page may never do.
func (p *page) input(ctx context.Context, method string, params any) error {
	ictx, cancel := context.WithTimeout(ctx, inputTimeout)
	defer cancel()
	_, err := p.target.Call(ictx, method, params)
	if err != nil && ctx.Err() == nil && errors.Is(ictx.Err(), context.DeadlineExceeded) {
		return fmt.Errorf(i18n.Text("browser.entrada_sin_respuesta"), inputTimeout)
	}
	return err
}
