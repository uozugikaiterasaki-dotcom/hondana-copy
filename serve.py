"""PCで確認するためのサーバー。古いファイルがブラウザに残らないようにする。

実行方法: python serve.py
"""
import functools
import http.server
import os


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    # Windowsの設定によっては種類が正しく伝わらないため、指定しておく
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
        '.wasm': 'application/wasm',
    }

    # 大きいファイルの送信中に接続が切れないようにする
    protocol_version = 'HTTP/1.1'

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


if __name__ == '__main__':
    handler = functools.partial(NoCacheHandler, directory=os.path.dirname(os.path.abspath(__file__)))
    with http.server.ThreadingHTTPServer(('127.0.0.1', 8765), handler) as server:
        print('http://localhost:8765 で開いてください(終了は Ctrl + C)')
        server.serve_forever()
