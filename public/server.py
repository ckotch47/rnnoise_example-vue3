#!/usr/bin/env python3
from http.server import HTTPServer, SimpleHTTPRequestHandler

class CORSRequestHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', '*')
        super().end_headers()
        
    def guess_type(self, path):
        mimetype = super().guess_type(path)[0]
        if path.endswith('.js'):
            return 'application/javascript'
        return mimetype

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

if __name__ == '__main__':
    server = HTTPServer(('localhost', 8000), CORSRequestHandler)
    print("Сервер запущен на http://localhost:8000 (с CORS)")
    server.serve_forever()