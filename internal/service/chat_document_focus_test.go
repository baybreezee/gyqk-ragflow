package service

import (
	"testing"

	"ragflow/internal/common"
)

func TestChatDocumentFocus(t *testing.T) {
	pushServiceDB(t, setupServiceTestDB(t))
	ctx := serviceTestContext(t, "user-1", "user-1")
	insertTestKB(t, "kb", "user-1", 1, 1, 1)
	insertTestKB(t, "other", "user-1", 1, 1, 1)
	insertTestDoc(t, "ok", "kb", 1, 1)
	insertTestDoc(t, "running", "kb", 1, 1)
	insertTestDoc(t, "empty", "kb", 1, 0)
	insertTestDoc(t, "outside", "other", 1, 1)
	insertTestIngestionTask(t, "t1", "user-1", "running", "kb")
	insertTestIngestionTaskWithStatus(t, "t2", "user-1", "ok", "kb", common.COMPLETED)
	insertTestIngestionTaskWithStatus(t, "t3", "user-1", "empty", "kb", common.COMPLETED)
	insertTestIngestionTaskWithStatus(t, "t4", "user-1", "outside", "other", common.COMPLETED)
	ds := []string{"kb"}
	if ids, err := chatDocumentFocus(ctx, ds, nil); err != nil || ids != nil {
		t.Fatal("unexpected restriction for normal questions")
	}
	opts := map[string]any{"focus_document_id": "ok"}
	if ids, err := chatDocumentFocus(ctx, ds, opts); err != nil || len(ids) != 1 || ids[0] != "ok" {
		t.Fatalf("ready document was rejected: %v %v", ids, err)
	}
	if _, err := chatDocumentFocus(t.Context(), ds, opts); err == nil {
		t.Fatal("accepted unauthenticated request")
	}
	for _, id := range []any{nil, "", 1, "missing", "running", "empty", "outside"} {
		if _, err := chatDocumentFocus(ctx, ds, map[string]any{"focus_document_id": id}); err == nil {
			t.Errorf("accepted invalid focus %v", id)
		}
	}
}
