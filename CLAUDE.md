# Chess Coach AI: asistan notu

- Kullanıcı yalnızca **Chess** (büyük/küçük harf fark etmez) yazarsa veya `/chess` komutunu kullanırsa [docs/chess-baslangic.md](docs/chess-baslangic.md) akışını uygula. Önce kurulum, profil ya da devam oturumu olduğunu belirle.
- Plan, profil ve ilerleme `coach.json` içinde durur ([şema](docs/kocluk-dosyasi.md)). Planı değiştirmek için uygulama koduna dokunma, bu dosyayı düzenle, sonra `python scripts/coach-file.py validate` ve `sync` çalıştır.
- Maç raporu: `scripts/refresh-report.py` ([otomasyon](docs/otomasyon.md)). Arayüz: `python -m http.server 8765 --bind 127.0.0.1 --directory dist`.
- Kişisel veriyi (rapor, coach.json, maç arşivi) repoya ekleme. `.gitignore` bunları dışarıda tutar.
- Kullanıcıyla Türkçe konuş.
