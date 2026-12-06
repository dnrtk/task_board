package server

import (
	"fmt"
	"log"
	"os"
	"time"
)

// renameFn はテストで差し替えられるようにしてある
var renameFn = os.Rename

// writeFileAtomic は tmp に書いてから置き換える。
// Windows ではウイルス対策ソフトや検索インデクサ、エディタ等が一瞬ファイルを開いていると
// 置き換えが「Access is denied」で失敗することがあるため、少し待って再試行する。
// それでも駄目なら直接上書きに切り替える(保存できないよりはよい)。
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	tmp := path + ".tmp"
	if err := writeSync(tmp, data, perm); err != nil {
		return err
	}
	var err error
	wait := 20 * time.Millisecond
	for i := 0; i < 8; i++ { // 合計でおよそ 2 秒まで
		if err = renameFn(tmp, path); err == nil {
			return nil
		}
		time.Sleep(wait)
		wait *= 2
		if wait > 500*time.Millisecond {
			wait = 500 * time.Millisecond
		}
	}
	log.Printf("warn: %s の置き換えに失敗したため直接上書きします(%v)", path, err)
	if werr := writeSync(path, data, perm); werr != nil {
		return fmt.Errorf("%s に保存できません: %v(ほかのプログラムがファイルを開いていないか、読み取り専用になっていないか確認してください)", path, werr)
	}
	_ = os.Remove(tmp)
	return nil
}

func writeSync(path string, data []byte, perm os.FileMode) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, perm)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
