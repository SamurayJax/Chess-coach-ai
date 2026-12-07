# Chess Coach AI

Chess.com maçlarını bir yapay zekâ asistanıyla analiz edip kendi tarayıcında açabileceğin bir satranç arayüzü. Maçları hamle hamle inceleyebilir, kritik konumları tekrar oynayabilir ve haftalık çalışma planını takip edebilirsin.

*Chess.com game review, Stockfish analysis, and a personal study plan in your browser.*

## Nereden başlamak istersin?

| Amaç | İzlenecek yol |
| --- | --- |
| Arayüzü denemek | [Yerelde çalıştır](#yerelde-çalıştır) ve açılışta gelen kurmaca demo maçlarını incele. |
| Kendi maçlarımı incelemek | [Hazır promptu](#asistana-verilecek-prompt) kullan ve çıkan JSON dosyasını **Rapor yükle** ile aç. |
| Kendi hatalarımı tahtada çalışmak | Arayüzü [yerel sunucuyla](#antrenman) aç ve **Antrenman** sekmesine gir. |
| Bir arşiv konumunu yeniden değerlendirmek | Maç arşivinde herhangi bir hamleyi seçip **Konumu analiz et** düğmesine bas. [Mimari](docs/mimari.md) |
| Asistanla düzenli çalışmak | [Kurulumu](docs/asistan-promptu.md) bir kez yap, sonra yeni oturumda **Chess** yaz. [Chess ile koçluk](#chess-ile-koçluk) |
| Raporu düzenli yenilemek | [Yerel yenileyiciyi](docs/otomasyon.md) elle veya sekiz saatte bir çalıştır. |
| Kendi sürümümü geliştirmek | GitHub’da **Fork** seçeneğini kullan, fork’u klonla ve [katkı rehberine](CONTRIBUTING.md) bak. |

## Yerelde çalıştır

1. Repoyu bilgisayarına klonla ve proje klasörünü aç.
2. Python 3 ile arayüzü başlat.

   ```sh
   python scripts/coach-server.py --open
   ```

3. Tarayıcıdan [Chess Coach AI](http://127.0.0.1:8765) adresini aç. Kurmaca demo maçlarından birini seçebilir veya kendi JSON raporunu yükleyebilirsin.

Sunucu yalnızca kendi bilgisayarından erişilir. Stockfish 19 Lite tek iş parçacığıyla cihazında çalışır. Motorun yaklaşık 1,9 MB’lık dosyaları ilk analiz isteğinde yüklenir. **Maç arşivi** her maçın yanında **Bu maçın en büyük hataları** listesini gösterir: satıra tıklayınca tahta o konuma gider, **Antrenmanda çöz** aynı konumu bulmaca olarak açar.

## Antrenman

**Genel bakış** ve **Maç arşivi** tahtalarında maç kendi kendine oynar. Kritik anda hatalı hamlenin karesinde "Hata" yazar ve motorun önerisi, sen doğru hamleyi deneyene ya da istenene kadar gizli kalır. **Kaybettiğin maçları incele** kayıpları sırayla oynatır.

**Antrenman** sekmesi doğrudan oynanabilir bir tahta açar. Taşı sürükleyerek ya da önce taşa, sonra hedef kareye tıklayarak oynarsın. Sağ tık kareyi işaretler, sağ tuşla sürüklemek ok çizer.

- **Bulmaca.** Bütün maçlarındaki hatalarından (önce kaybettiklerin, sonra berabere bitenler ve kazandıkların) ve asistanın hazırladığı setten gelir. Yanlış hamlede rakibin en güçlü cevabı tahtada gösterilir. Çözümden sonra motorun devam yolu, yakın alternatifler ve maçta oynadığın hamle görünür.
- **Not ve tekrar.** Hatadan sonra neden o hamleyi oynadığını yazarsın. Konum birkaç gün sonra yeniden gelir. Çözemezsen eski notun gösterilir ve yeni not yazmadan geçemezsin.
- **Açılış dersi.** Asistan zorlandığın açılış için hamle sırasını hazırlar, rakibin hamlelerini tahta oynar.
- **Analiz maçı.** Rakip varsayılan olarak insan gibi oynar: çoğu hamlesi iyidir, seviyene göre ara sıra dikkatsizlik ya da taş bırakan bir hata yapar. Kısa ceza dersleri için bilerek taş bırakan rakip de seçilebilir. Maç sonunda hangi hataları cezalandırdığın ve kendi hataların listelenir.
- **Rakip bekleme süresi.** Rakip hamlesinden önce ayardaki süre kadar bekler (varsayılan 5 sn) ve taş kareden kareye kayar. **Beklemeden oyna** beklemeyi atlar.
- **Sohbet.** Tahtanın yanından asistanına konum hakkında kısa soru sorabilirsin. Açmak için `python scripts/coach-record.py chat --preset claude` ya da `--preset codex`. Sohbet kendi asistan aboneliğini kullanır ve varsayılan olarak kapalıdır.

Sonuçların ve notların seçtiğin kayıt klasörüne yazılır, asistan bir sonraki `Chess` oturumunda okur. Biçimler için [antrenman biçimine](docs/antrenman-formati.md) bak. Düz dosya sunumuyla (`python -m http.server --directory dist`) arayüz yine açılır, ama sonuçlar yalnızca tarayıcıda kalır ve sohbet kapalıdır.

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

## Chess ile koçluk

[Kurulumu](docs/asistan-promptu.md) bir kez yap. Sonra asistanını bu klasörde yeni bir oturumda aç ve **Chess** yaz. İlk seferde geçmişini, hedef tempo ve puanını, kaynaklarını ve gerçekten ayırabildiğin süreyi sorar, güncel puanını Chess.com'dan alır ve planı yazar. Sonraki her `Chess` kaldığın yerden devam eder.

Profil, tarihli puanlar, plan sürümleri ve seanslar seçtiğin yerel klasördeki [koçluk kaydında](docs/kayit-formati.md) durur. Asistan planı ve koç notunu bu kayıttan günceller, **Çalışma planı** sekmesi yeni planı gösterir. Asistan aynı oturumda antrenman sonuçlarını ve notlarını okur, yeni bulmaca, açılış dersi ve analiz maçı hazırlar. Kurmaca bir kayıt için [örneğe](docs/ornek-kayit.json) bak.

## Veriler

Arayüz, seçtiğin rapor dosyasını tarayıcıda işler. Çalışma planında işaretlediğin günler aynı tarayıcıda saklanır. Arşivde seçili konumun analizi tarayıcıda çalışır. Yeni maç grubunu analiz etmek için asistanını veya yerel rapor yenileyiciyi kullan. Koçluk kaydın, antrenman setin, sonuç günlüğün ve `.chess-coach/` klasörü Git dışında kalır. Açık kaynak katkılarında arayüzü sınamak için kurgusal veri kullan.

Raporun alanları için [JSON şemasına](docs/rapor-formati.md) bak.

## Geliştirme

Arayüz düz HTML, CSS ve JavaScript kullanır. Maç verisi üretmek, arayüzü değiştirmek ve arayüzü güncellemek için [mimari ve güncelleme rehberine](docs/mimari.md) bak. Otomatik testler `python -m unittest discover -s tests` ile çalışır. Bir hata düzeltmek veya özellik önermek için [katkı rehberini](CONTRIBUTING.md) izle.

Arayüz kodu [MIT lisansıyla](LICENSE) sunulur. Stockfish ve varlıkların lisansları kendi dağıtımlarıyla birlikte gelir.
