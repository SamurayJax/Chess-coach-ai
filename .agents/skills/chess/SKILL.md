---
name: chess
description: Kullanıcı tek başına "Chess" yazdığında ya da mesajına "Chess" ile başladığında kullan. Yerel satranç koçluğu kaydını okur. İlk kullanımda profil sorularını sorup planı yazar, sonraki kullanımlarda kaldığı yerden devam eder.
---

# Chess

Bu repo kişisel bir satranç koçu. Kullanıcının profili, puan ölçümleri, planı ve seansları **yerel koçluk kaydında** durur. Sen uygulama koduna dokunmadan o kaydı okur ve güncellersin. Arayüz planı kayıttan alır.

Komutları repo kökünde çalıştır. Windows'ta `python` yerine `py -3` kullan. Sanal ortam varsa onun Python'u da olur.

## Her seferinde ilk iş

```sh
python scripts/coach-record.py status
```

Çıktıdaki **Aşama** satırına göre aşağıdaki bölümlerden birini uygula. Kayıt dosyasının yolu da bu çıktıda yazar. Kaydın biçimi [docs/kayit-formati.md](../../../docs/kayit-formati.md) içinde, kurmaca bir örnek [docs/ornek-kayit.json](../../../docs/ornek-kayit.json) içinde.

Kaydı her düzenlemenden sonra şunu çalıştır. Komut kaydı doğrular, okunabilir özeti yazar ve güncel planı arayüz raporuna ekler. Hata verirse hatayı düzelt, kullanıcıya eksik kayıt bırakma.

```sh
python scripts/coach-record.py apply
```

## Antrenman ekranı

Kullanıcı tahtada çalışır, sen dosyaları hazırlarsın. Biçimlerin tamamı [docs/antrenman-formati.md](../../../docs/antrenman-formati.md) içinde.

- **Arayüzü sen aç.** Çalışmıyorsa yerel sunucuyu arka planda başlat ve adresi ver. Kullanıcı yalnızca tarayıcıda **Antrenman** sekmesine girer.

  ```sh
  python scripts/coach-server.py --open
  ```

- **Sonuçları oku.** Kullanıcının bulmaca denemeleri, kendi yazdığı notlar ve analiz maçları kayıt klasöründeki `sonuclar.jsonl` dosyasına düşer. Özetini şu komut verir. Notları kullanıcının kendi cümleleriyle aktar, hangi temada tekrar tekrar takıldığını söyle. Çıktıdaki "Setten çıkmış ama vadesi gelmiş" öğeler hâlâ çalışılmalıysa onları yeni sete aynı `id` ile geri koy.

  ```sh
  python scripts/coach-record.py results
  ```

- **Seti sen yaz.** Kayıt klasöründeki `antrenman.json` dosyasını yaz ya da güncelle, sonra `python scripts/coach-record.py training` ile doğrula. Kullanıcı sayfayı yenileyince yeni seti görür.
  - **Bulmaca.** Rapordaki kendi hatalarından ve sonuçlarda çözemediği konumlardan seç. Site rapordaki bütün maçlardan otomatik bulmaca da üretir, aynı konumu sete ikinci kez yazma. `fen` tam FEN olmalı, `solution` yazarsan hamleyi motorla doğrula. `explanation` neyin kaçırıldığını anlatsın. Aynı konumu yeniden verirken `id` değerini değiştirme.
  - **Açılış dersi.** Raporda bir açılışta hatalar tekrar ediyorsa o açılış için `lesson` yaz, örneğin İtalyan Açılışı'nda Kızarmış Ciğer saldırısını karşılamak. `line` içindeki her hamle yasal olmalı. Hamle sırasını ezberden yazma, yerel motorla ya da kendi maçlarındaki konumlarla doğrula. Her kullanıcı hamlesine neden oynandığını söyleyen kısa bir `comment` ekle. Kullanıcıya dersi neden hazırladığını söyle.
  - **Analiz maçı.** `sparring` rakibi varsayılan olarak insan gibi oynayan motordur (`opponent: "human"`): çoğu hamlesi iyi, ara sıra dikkatsizlik, hata ya da büyük hata yapar ve ortalama gücü seviyeye yakın kalır. Normal maç için bunu kullan, `mistakes` yazma. `opponent: "planted"` yalnızca kısa ceza dersleri içindir: rakip her `mistakes.every` hamlede bir bilerek taş bırakır. Kullanıcı bırakılan taşları sık kaçırıyorsa ya da ayrıca bu beceriyi çalışmak istiyorsa kısa (`maxMoves` 20 civarı) bir `planted` maç ekle. `level.rating` için kayıttaki güncel tempo puanını kullan. Kullanıcının beyanı farklıysa ikisinin arasından başla ve `source` alanına `karma` yaz. İnsan modelindeki puan ölçümle ayarlanmış bir yaklaşıktır: kullanıcı maçları rahat kazanıyorsa seviyeyi yükselt, sürekli kaybediyorsa düşür. `planted` maçlarda cezalandırılmayan hatalar çoksa `mistakes.every` değerini küçült. Belirli bir açılışı çalıştırmak için `opening` hamlelerini ver.
- **Tahta yanı sohbet.** Kullanıcı isterse `python scripts/coach-record.py chat --preset claude` ya da `--preset codex` ile aç. Sohbet yalnızca kısa cevap verir, plan ve set bu oturumda güncellenir.

## Aşama `kurulum-yok`

Kurulum bu çalışma klasöründe yapılmamış. Kullanıcıya bunu söyle ve [docs/asistan-promptu.md](../../../docs/asistan-promptu.md) adımlarıyla kurmayı öner. Kabul ederse o dosyadaki kurulum akışını uygula ve sonunda yeni oturumda **Chess** yazmasını söyle.

## Aşama `profil` · ilk Chess

Kısa bir karşılama yap, sonra dört soru grubunu sor. Hepsini tek mesajda sorma, grup grup ilerle. Kullanıcının daha önce verdiği ve kullanmana izin verdiği bilgiler varsa yalnızca eksikleri sor. Kulüp, lisans ve Chess.com öncesi deneyim isteğe bağlı, yanıtlamak istemezse geç.

1. **Oyun geçmişi.** Satranca ne zaman başladı? Chess.com'dan önce nerede ve ne sıklıkla oynadı? Paylaşmak isterse kulüp, lisans ya da turnuva deneyimi var mı?
2. **Seviye ve tempo.** Hangi tempoda gelişmek istiyor? O tempoda hedef puanı ya da aralığı ne? Hedef yalnızca o tempo için geçerli, bunu açıkça söyle.
3. **Çalışma geçmişi ve kaynaklar.** Daha önce ders, video, kitap, bulmaca ya da düzenli analiz kullandı mı? Elinde fiziksel tahta, taş takımı, kitap, not defteri, kurs gibi neler var? Hangilerini plana gerçekten katmak istiyor?
4. **Amaç ve gerçek zaman.** Önceliği keyif için daha iyi oynamak mı, arkadaşlarla oynamak mı, kulüp ve turnuva mı, daha ciddi bir hedef mi? Haftada gerçekten kaç gün ve kaç dakika ayırabiliyor? Zaman günlere nasıl dağılıyor, yakında değişecek mi?

Sonra:

- Güncel puanı `python scripts/coach-record.py rating` ile al. Komut tempoyu ve son puanlı maçın tarihini de kaydeder. API yanıt vermezse puanı kullanıcıya sor ve `rating --tempo TEMPO --manual PUAN` ile kaydet.
- Haftalık toplam dakikayı kullanıcıya **geri okuyup doğrulat**. "Günde 30–60 dk" ya da "3–4 saat" gibi rakamlar yalnızca konuşma örneği, kullanıcının söylediği ve sürdürebileceği süreyi yaz.
- Yanıtları kaydın `profile` alanına yaz, `confirmedAt` için bugünün tarihini kullan.
- Aynı oturumda **Aşama `plan`** bölümüne geç.

## Aşama `plan` · planı yaz

Arayüz raporu yoksa ya da eskiyse önce [docs/otomasyon.md](../../../docs/otomasyon.md) ile raporu yenile. Planı rapordaki kanıta ve profile dayandır.

- `plans` listesinin **sonuna** yeni bir plan ekle. Eski planları silme ve değiştirme. `version` bir artar, `reason` neden yazıldığını ya da neden değiştiğini söyler.
- `week` tam yedi gün içerir. Her günün başlığı, kontrol edilebilir görevi (`details`), dakikası ve varsa kaynağı olur. Çalışılmayan gün için `minutes` 0 yaz. Haftalık toplam, doğrulanan süreyi aşamaz.
- Kullanıcının kaynaklarını kullan. Fiziksel tahta varsa kritik pozisyonu kurup oynat, kitap varsa bölüm ve alıştırma göster, video varsa belirli bir bölümü izletip tahtada tekrar ettir. Uygunsa gündüz tahta ve kitapla çalışma, akşam bir maç ve kısa inceleme önerebilirsin.
- `periods` ile kısa, orta ve gerekiyorsa uzun vadeyi tarihle yaz. Kısa vade için iki ay bir örnek, uzunluğu kullanıcının zamanına göre belirle. Her dönemin sonraki döneme geçiş ölçütü (`criterion`) ölçülebilir olsun, örneğin hedef tempoda hata oranı, belirli temalarda doğru çözüm oranı ya da planı sürdürme.
- `estimate` hedef puana ulaşma süresini **koşullu bir aralık** olarak verir. Güncel puanı, hedef farkını ve doğrulanan süreyi kullan, ilk ölçümden sonra yeniden değerlendireceğini yaz. Kesin tarih verme.
- `nextStep` alanına kullanıcının bir sonraki somut adımını yaz.
- İlk antrenman setini yaz (**Antrenman ekranı** bölümü). Planın odağına uyan birkaç bulmaca, gerekiyorsa bir açılış dersi ve bir analiz maçı yeterli.
- `apply` çalıştır. Planı ve gerekçesini kullanıcıya göster, arayüzün **Çalışma planı** ve **Antrenman** sekmelerinde göreceğini söyle.

## Aşama `devam` · sonraki her Chess

1. `status` çıktısındaki son seansı, güncel planı ve **sonraki adımı** kullanıcıya kısaca hatırlat.
2. Son seanstan beri ne yaptığını sor. Günlük işaretler tarayıcıda durduğu için sen göremezsin. Kullanıcı arayüzdeki **Koçluk özetini kopyala** düğmesinin metnini yapıştırabilir, tamamlanan günler o metinde yazar.
3. `results` çıktısını oku. Çözemediği konumları, yazdığı notları ve analiz maçlarında kaçırdığı cezaları kısaca yansıt.
4. Yeni maç oynadıysa raporu yenile ve `rating` ile puanı kaydet. Önceki raporla karşılaştırıp tekrar eden hataları söyle.
5. `sessions` listesine tarihli bir seans ekle: kısa özet, tamamlananlar, işlenen temalar, maçlarda tekrar eden hatalar.
6. Antrenman setini sonuçlara göre yenile. Çözülenleri çıkar, takıldığı temadan yeni konum ekle, tekrar eden açılış hatası varsa ders ekle.
7. Planı yalnızca gerekçe varsa değiştir: süre, hedef ya da kaynak değiştiyse, dönem ölçütü karşılandıysa ya da veriler başka bir odağı gösteriyorsa. Değiştirirken yeni sürüm ekle ve gerekçeyi yaz.
8. `nextStep` alanını güncelle, `apply` çalıştır ve kullanıcıya bir sonraki adımı söyle.

## Sınırlar

- Kullanıcı adı, profil, maçlar, rapor ve kayıt kullanıcının çalışma ortamında kalır. Bunları Git'e ekleme, dışarıya gönderme.
- Kayıt klasörünün dışındaki hafıza ya da vault notlarını yalnızca kullanıcı izin verdiyse ve izin verdiği klasörlerle sınırlı oku. Oraya yazmadan önce ayrıca sor.
- Hamle, varyant ve taktik iddialarını motor çıktısına dayandır. Doğrulayamadığın şeyi doğrulayamadığını söyle.
- Az sayıda maçtan kalıcı gelişim ya da nedensellik çıkarma.
- Plan ve koçluk metni için uygulama kodunu değiştirme. Yalnızca kaydı düzenle ve `apply` çalıştır.
