// Package web はビルド済みの画面(web/dist)をバイナリに埋め込む。
// 画面のソースは web/src。ビルドは npm run build(scripts/build.* から呼ばれる)。
package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// FS は dist の中身を返す(index.html が直下に来る)。
func FS() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err)
	}
	return sub
}
