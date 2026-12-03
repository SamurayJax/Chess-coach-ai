# Chess Coach AI

Chess.com maçlarını bir yapay zekâ asistanıyla analiz edip sonuçları kendi tarayıcında açabileceğin bir satranç arayüzü. Maçları tahtada inceleyebilir, kritik hamleleri tekrar oynayabilir ve haftalık çalışma planını takip edebilirsin.

## Yerelde çalıştır

1. Repoyu bilgisayarına klonla ve proje klasörünü aç.
2. Python 3 ile arayüzü başlat.

   ```sh
   python -m http.server 8765 --bind 127.0.0.1 --directory dist
   ```

3. Tarayıcıdan [Chess Coach AI](http://127.0.0.1:8765) adresini aç.
4. Aşağıdaki promptu, yerel dosyalara ve komut satırına erişebilen asistanına ver. Üretilen JSON dosyasını arayüzde **Rapor yükle** ile aç.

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

Arayüz, seçtiğin rapor dosyasını tarayıcıda işler. Çalışma planında işaretlediğin günler aynı tarayıcıda saklanır. API sorguları ve Stockfish analizi, seçtiğin asistanın çalıştığı ortamda yürütülür. Açık kaynak katkılarında arayüzü sınamak için kurgusal veri kullan.

Raporun alanları için [JSON şemasına](docs/rapor-formati.md) bak.
