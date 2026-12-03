# Katkıda bulun

## Bir başlangıç noktası seç

- Bir hata bulduysan GitHub Issues'da arayüz bölümü, tarayıcı, beklenen davranış ve hatayı kurmaca demoyla tekrarlama adımlarını paylaş.
- Küçük bir düzeltme için repoyu fork et, fork’unu klonla ve kendi dalında değişiklik yap.
- Yeni bir rapor alanı, analiz yöntemi veya motor seçeneği öneriyorsan önce bir Issue aç. Hangi kullanımın iyileşeceğini ve örnek çıktıyı kısaca yaz.

## Geliştir ve doğrula

1. [README’deki yerel başlatma adımlarını](README.md#yerelde-çalıştır) uygula.
2. Değişikliği açılıştaki kurmaca raporla dene. Maç seçimi, hamle gezintisi veya rapor yüklemeye dokunduysan ilgili akışı ayrıca dene.
3. Rapor alanı değiştiyse, [biçim belgesini](docs/rapor-formati.md) ve kurmaca örneği güncelle. Önceki bir rapor dosyasının da açıldığını doğrula.
4. Pull request açıklamasında neyin değiştiğini, nasıl doğruladığını ve varsa rapor formatının nasıl etkilendiğini yaz.

JavaScript sözdizimi ve örnek JSON için Node.js ve Python 3 ile şu kontrolleri çalıştırabilirsin.

```sh
node --check dist/app.js
python -m json.tool dist/demo.json
```

## Paylaşılabilen veriler

Issue, ekran görüntüsü, commit ve pull request’lerde kurmaca kullanıcı adları ve maçlar kullan. Gerçek raporları, API anahtarlarını, oturum bilgilerini ve maç önbelleğini yerel çalışma alanında tut. Göndermeden önce `git diff --cached --name-only` ile commit’e girecek dosyaları kontrol et.
