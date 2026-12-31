package service

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"ragflow/internal/storage"
	"strings"
	"testing"
)

func TestJointTablePageScope(t *testing.T) {
	row := testChartRow()
	row["doc_type_kwd"] = "table"
	row["position_int"] = [][]int{{2, 1, 3, 1, 3}, {3, 1, 3, 1, 3}}
	row["page_num_int"] = []int{2, 3}
	row["available_int"] = 1
	ids := []string{"ff"}
	fetch := func(ctx context.Context) []visualEvidence {
		return citedVisuals(ctx, "kb", ids, ids, []map[string]any{row})
	}
	hits := fetch(t.Context())
	if len(hits) != 1 || hits[0].hit.pageLabel() != "2-3" {
		t.Fatalf("span: %+v", hits)
	}
	if len(fetch(context.WithValue(t.Context(), focusedDocumentKey{}, []string{"other"}))) > 0 {
		t.Fatal("focus escaped")
	}
	row["available_int"] = 0
	if len(fetch(t.Context())) > 0 {
		t.Fatal("disabled hit")
	}
	row["available_int"] = 1
	for _, p := range [][]int{nil, {2}, {3, 4}, {2, 4}} {
		row["page_num_int"] = p
		if len(fetch(t.Context())) > 0 {
			t.Fatalf("invalid page metadata: %v", p)
		}
	}
	if validTableSpan([]int{2, 4}, []int{2, 4}) || validTableSpan([]int{1, 2, 3, 4, 5}, []int{1, 2, 3, 4, 5}) {
		t.Fatal("gap or over limit")
	}
}
func TestJointReviewImages(t *testing.T) {
	pushServiceDB(t, setupServiceTestDB(t))
	ctx := serviceTestContext(t, "user-1", "user-1")
	insertTestKB(t, "kb", "user-1", 1, 1, 1)
	insertTestDoc(t, "doc", "kb", 1, 1)
	store := storage.NewMemoryStorage()
	factory := storage.GetStorageFactory()
	old := factory.GetStorage()
	factory.SetStorage(store)
	t.Cleanup(func() { factory.SetStorage(old) })
	var rows []map[string]any
	ids := []string{"aa", "bb", "cc", "dd", "ee"}
	for i, id := range ids {
		var b bytes.Buffer
		if err := png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 100+i, 80))); err != nil {
			t.Fatal(err)
		}
		if err := store.Put(ctx, "kb", id, b.Bytes()); err != nil {
			t.Fatal(err)
		}
		r := testChartRow()
		r["id"], r["img_id"], r["position_int"] = id, "kb-"+id, [][]int{{i + 1, 1, 10, 1, 10}}
		rows = append(rows, r)
	}
	hits := citedVisuals(ctx, "kb", []string{"cc", "cc", "aa", "bb", "dd", "ee"}, ids, rows)
	if len(hits) != 5 || hits[0].hit.key != "cc" || hits[1].hit.key != "aa" {
		t.Fatal("duplicate or order")
	}
	msg, receipt := reviewImages(ctx, "compare", hits, 50000)
	if msg == nil || len(msg.UserInputMultiContent) != 5 || !strings.Contains(receipt, "images=4") || strings.Contains(receipt, "base64") || !strings.Contains(msg.UserInputMultiContent[0].Text, "PDF page 3 [ID:2]") {
		t.Fatal(receipt)
	}
	if *msg.UserInputMultiContent[1].Image.URL == *msg.UserInputMultiContent[2].Image.URL {
		t.Fatal("same image twice")
	}
	if msg, _ := reviewImages(ctx, "compare", hits, 100); msg != nil {
		t.Fatal("budget exceeded")
	}
	if msg, _ := reviewImages(t.Context(), "compare", hits, 50000); msg != nil {
		t.Fatal("unauthorized")
	}
}
