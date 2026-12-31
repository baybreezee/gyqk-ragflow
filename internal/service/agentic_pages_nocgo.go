//go:build !cgo

package service

import "context"

func reviewTablePages(context.Context, kbChart) []string { return nil }
