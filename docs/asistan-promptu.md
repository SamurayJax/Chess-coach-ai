# Kurulum ve Chess komutu

Kurulum bir kez yapılır. Sonraki her seansa aynı asistan ortamında yeni bir oturum açıp **Chess** yazarak dönersin.

## 1. Kurulum oturumu

Yerel dosyalara ve komut satırına erişebilen asistanını bu repo klasöründe aç ve şu mesajı ver.

```text
Bu Chess Coach AI reposunu kur. README.md, docs/otomasyon.md,
docs/rapor-formati.md ve docs/kayit-formati.md dosyalarını oku.

Chess.com kullanıcı adım <KULLANICI_ADI>.

Önce bana kişisel planımı, çalışma geçmişimi ve raporlarımı hangi yerel
klasöre veya vault içindeki proje alanına kaydetmek istediğimi sor.
Mevcut bir hafıza ya da vault kullanmak istersen ayrıca izin iste ve
hangi klasörleri okuyabileceğini bana onaylat.

Sonra scripts/coach-record.py init ile kurulum dosyasını ve boş kaydı
oluştur. Son 30 tamamlanmış puanlı rapid maçımı rapor yenileyiciyle
yerel Stockfish üzerinden analiz et ve raporu dist/data.json dosyasına
yaz. Daha az maç varsa kapsamı ve tarih aralığını belirt. Gerekli araç
veya veri eksikse hangi kısmı doğrulayamadığını söyle.

Kullanıcı adım, maç verilerim, raporum ve kaydım benim çalışma ortamımda
kalsın. Git'e hiçbirini ekleme.

Kurulum bitince arayüzü scripts/coach-server.py ile yerelde başlat,
adresi ver ve bana şunu söyle:
çalıştırmak için yeni bir oturum aç ve Chess yaz. Profil sorularını bu
oturumda sorma.
```

## 2. İlk Chess

Yeni bir oturum aç ve yalnızca `Chess` yaz. Asistan kaydı okur, profil boş olduğu için dört soru grubunu sorar: oyun geçmişin, hedef tempo ve puan, çalışma geçmişin ve kaynakların, amacın ve gerçekten ayırabildiğin süre. Güncel puanını Chess.com'dan alır, haftalık süreyi sana doğrulatır ve ilk planı yazar. Plan arayüzün **Çalışma planı** sekmesinde görünür.

## 3. Sonraki her Chess

Yine yeni oturumda `Chess` yaz. Asistan son seansı ve açık kalan adımı hatırlatır, ne yaptığını sorar, yeni maç varsa raporu yeniler, seansı tarihle kaydeder ve gerekiyorsa planı gerekçesiyle günceller. Arayüzdeki **Koçluk özetini kopyala** düğmesinin metnini yapıştırırsan tamamladığın günleri de görür.

## Komut nasıl çalışıyor?

Repodaki `AGENTS.md` ve `CLAUDE.md`, asistana `Chess` mesajında `.agents/skills/chess/SKILL.md` dosyasını okumasını söyler. Bu dosyaları oturum başında yükleyen asistanlarda tek başına `Chess` yeterlidir ve oturumu bu repo klasöründe açman gerekir.

Asistanın bu dosyaları kendiliğinden okumuyorsa ya da başka bir klasörde çalışıyorsan şu mesajı kullan.

```text
Chess. <REPO/KLASÖRÜ> içindeki .agents/skills/chess/SKILL.md dosyasını
aç ve kaldığımız yerden devam et.
```

Koçluk kaydı yerelde durduğu için asistanın yerel dosya erişimi olmalı.
