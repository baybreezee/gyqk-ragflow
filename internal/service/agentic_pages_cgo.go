//go:build cgo

package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"image/jpeg"
	"math"
	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/deepdoc/parser/pdf/pdfium"
	"ragflow/internal/permission"
	"ragflow/internal/storage"
)

// Stitched crops may omit headers or even mix two different tables.
// Re-render only the exact source pages from the authorized local PDF.
func reviewTablePages(ctx context.Context, h kbChart) []string {
	if h.page < 1 || h.lastPage < h.page || h.lastPage-h.page >= maxReviewImages || CheckDocumentAccess(ctx, h.doc, h.kb, permission.OperationRead) != nil {
		return nil
	}
	doc, err := dao.NewDocumentDAO().GetByID(ctx, dao.DB, h.doc)
	if err != nil || doc == nil || doc.KbID != h.kb || doc.Name == nil || !common.IsPDFName(*doc.Name) || doc.Size <= 0 || doc.Size > 48<<20 {
		return nil
	}
	bucket, key, err := DocumentStorageAddress(ctx, doc)
	store := storage.GetStorageFactory().GetStorage()
	if err != nil || store == nil {
		return nil
	}
	raw, err := store.Get(ctx, bucket, key)
	if err != nil || int64(len(raw)) != doc.Size || !bytes.HasPrefix(raw, []byte("%PDF-")) {
		return nil
	}
	var result []string
	for p := h.page - 1; p < h.lastPage; p++ {
		if ctx.Err() != nil {
			return nil
		}
		w, height, e := pdfium.PageSize(raw, p)
		if e != nil || !(w > 0 && height > 0 && w < 10000 && height < 10000) {
			return nil
		}
		img, e := pdfium.RenderPage(raw, p, math.Min(160, 72*1800/math.Max(w, height)))
		if e != nil || img == nil {
			return nil
		}
		var b bytes.Buffer
		if jpeg.Encode(&b, img, &jpeg.Options{Quality: 90}) != nil || b.Len() > 2<<20 {
			return nil
		}
		result = append(result, "data:image/jpeg;base64,"+base64.StdEncoding.EncodeToString(b.Bytes()))
	}
	return result
}
