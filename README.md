# Chess Coach AI

Chess.com maçlarını bir yapay zekâ asistanıyla analiz edip kendi tarayıcında açabileceğin bir satranç arayüzü. Maçları hamle hamle inceleyebilir, kritik konumları tekrar oynayabilir ve haftalık çalışma planını takip edebilirsin.

*Chess.com game review, Stockfish analysis, and a personal study plan in your browser.*

## Nereden başlamak istersin?

| Amaç | İzlenecek yol |
| --- | --- |
| Arayüzü denemek | [Yerelde çalıştır](#yerelde-çalıştır) ve açılışta gelen kurmaca demo maçlarını incele. |
| Kendi maçlarımı incelemek | [Hazır promptu](#asistana-verilecek-prompt) kullan ve çıkan JSON dosyasını **Rapor yükle** ile aç. |
| Bir arşiv konumunu yeniden değerlendirmek | Maç arşivinde herhangi bir hamleyi seçip **Konumu analiz et** düğmesine bas. [Mimari](docs/mimari.md) |
| Raporu düzenli yenilemek | [Yerel yenileyiciyi](docs/otomasyon.md) elle veya sekiz saatte bir çalıştır. |
| Kendi sürümümü geliştirmek | GitHub’da **Fork** seçeneğini kullan, fork’u klonla ve [katkı rehberine](CONTRIBUTING.md) bak. |

## Yerelde çalıştır

1. Repoyu bilgisayarına klonla ve proje klasörünü aç.
2. Python 3 ile arayüzü başlat.

   ```sh
   python -m http.server 8765 --bind 127.0.0.1 --directory dist
   ```

3. Tarayıcıdan [Chess Coach AI](http://127.0.0.1:8765) adresini aç. Kurmaca demo maçlarından birini seçebilir veya kendi JSON raporunu yükleyebilirsin.

**Bulmaca** sekmesi kaybettiğin maçlardaki hata konumlarını oynanabilir tahtada açar: hamleyi tıklayarak veya sürükleyerek yaparsın, sağ tık kareyi işaretler, sağ tıkla sürükleme ok çizer. Yanlış hamlede rakibin en güçlü cevabı tahtada oynanır. Çözümden sonra motorun adayları, senin hamlen ve maçta oynadığın hamle değerlendirme farkıyla karşılaştırılır. **Çalışma planı** yerel [`coach.json`](docs/kocluk-dosyasi.md) dosyasından hedefi, dönemleri ve görevli haftalık planı gösterir. Stockfish 19 Lite tek iş parçacığıyla cihazında çalışır. Motorun yaklaşık 1,9 MB’lık dosyaları ilk analiz isteğinde yüklenir.

## Chess ile devam et

Kurulumdan sonra asistanda yalnızca **Chess** yaz (Claude Code’da `/chess`). Asistan [başlangıç notunu](docs/chess-baslangic.md) izler: ilk seansta kayıt konumunu seçtirir, ikinci seansta dört grup profil sorusuyla planı hazırlar, sonraki seanslarda kaldığın yerden devam eder. Plan ve ilerleme [koçluk dosyasında](docs/kocluk-dosyasi.md) tutulur, `scripts/coach-file.py` ile denetlenir.

## Asistana verilecek prompt

```text
Bu açık kaynak Chess Coach AI reposunun README.md dosyasını ve
docs/rapor-formati.md şemasını incele.
Chess.com kullanıcı adım <KULLANICI_ADI>. Son 30 tamamlanmış, puanlı
standart rapid maçımı Chess.com Published-Data API üzerinden getir.
Daha az maç varsa kapsamı ve tarih aralığını belirt.

Maçları yerel Stockfish ile incele. Tekrar eden hataları belirle ve her
bulguyu örnek maç, hamle numarası, oynanan hamle ve motorun önerdiği
hamleyle destekle. Bildiğin taktikleri doğrulamak için motor çıktısını
kullan. Bana Türkçe, günde 20 dakikalık 7 günlük bir çalışma planı yaz.

Chess.com bulmaca verisinde API'nin döndürdüğü özetlerle çalış.
Deneme geçmişi mevcut değilse planı tamamlanmış maçlarımdan üret.
Gerekli araç veya veri eksikse hangi kısmı doğrulayamadığını belirt.

Raporu arayüzün beklediği JSON biçiminde, kaynak repo dışında yerel bir
dosyaya kaydet. JSON içinde yedi günlük `plan` ve kanıta dayalı `focus`
alanlarını doldur. Mümkünse arayüzü yerelde başlat ve raporu içe aktarmam
için adresi ve dosya yolunu ver. Hesabımın kullanıcı adı, maç verileri,
raporu ve yerel dosyaları benim çalışma ortamımda tut. Kaynak repoda
yalnızca uygulama kodunu ve kurgusal örnek veriyi kullan.
```

## Veriler

Arayüz, seçtiğin rapor dosyasını tarayıcıda işler. Çalışma planında işaretlediğin günler aynı tarayıcıda saklanır. Arşivde seçili konumun analizi tarayıcıda çalışır. Yeni maç grubunu analiz etmek için asistanını veya yerel rapor yenileyiciyi kullan. Açık kaynak katkılarında arayüzü sınamak için kurgusal veri kullan.

Raporun alanları için [JSON şemasına](docs/rapor-formati.md) bak.

## Geliştirme

Arayüz düz HTML, CSS ve JavaScript kullanır. Maç verisi üretmek, arayüzü değiştirmek ve arayüzü güncellemek için [mimari ve güncelleme rehberine](docs/mimari.md) bak. Bir hata düzeltmek veya özellik önermek için [katkı rehberini](CONTRIBUTING.md) izle.

Arayüz kodu [MIT lisansıyla](LICENSE) sunulur. Stockfish ve varlıkların lisansları kendi dağıtımlarıyla birlikte gelir.
