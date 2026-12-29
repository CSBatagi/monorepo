'use client';

import Link from 'next/link';
import { ArrowDown, ArrowUpRight, Dices, MoveUpRight, ShipWheel, Swords, Trophy } from 'lucide-react';
import { ACTIVE_SEASON } from '@/lib/archivedFormats';
import { navigation } from '../ClubShell';
import CinematicBriefing from './CinematicBriefing';
import CinematicQuote from './CinematicQuote';

export default function CinematicHome() {
  return <div className="cinema-home">
    <section className="cinema-chapter cinema-hero" id="kulup" data-cinema-chapter="0" aria-labelledby="cinema-title">
      <div className="cinema-hero-copy">
        <p className="cinema-kicker"><span /> CS BATAĞI / TOPLANIN</p>
        <h1 id="cinema-title">Beyler, akşama<br /><span>kimler geliyor?</span></h1>
        <CinematicQuote />
        <div className="cinema-actions">
          <a href="#cinema-attendance-title" className="cinema-button">Katılım bildir <ArrowUpRight size={20} /></a>
          <Link prefetch={false} href="/team-picker" className="cinema-text-button"><Swords size={16} /> Takımları seç</Link>
        </div>
      </div>
      <CinematicBriefing />
      <div className="cinema-chapter-bottom"><a href="#rekabet" className="cinema-scroll"><span className="cinema-scroll-line" /> YOKLAMA TAMAMSA, HESAPLAŞMAYA GEÇ <ArrowDown size={14} /></a><span>01 — ÖNCE YOKLAMA</span></div>
    </section>

    <section className="cinema-chapter cinema-rivalry" id="rekabet" data-cinema-chapter="1" aria-labelledby="rivalry-title">
      <div className="cinema-section-copy"><p className="cinema-kicker">02 / HESAPLAŞMA VAKTİ</p><h2 id="rivalry-title">Dostluk maç<br /><span>başlayana kadar.</span></h2><p className="cinema-lede">Kim tepede, kim yine takıma suç atıyor?<br />Tablo burada. İtirazlar maçtan sonra.</p></div>
      <div className="cinema-competitions">
        <Link prefetch={false} href={`${ACTIVE_SEASON.href}?sekme=gruplar`} className="cinema-competition"><div className="cinema-card-top"><span>01 / GRUPLAR</span><ArrowUpRight size={22} /></div><ShipWheel className="cinema-emblem" strokeWidth={.6} /><div><h3>{ACTIVE_SEASON.label}</h3><p>Beşer kişilik gruplar. İlk iki çeyrek finale.</p></div><span className="cinema-card-cta">TABLOYA BAK <MoveUpRight size={15} /></span></Link>
        <Link prefetch={false} href={`${ACTIVE_SEASON.href}?sekme=kura`} className="cinema-competition"><div className="cinema-card-top"><span>02 / KURA</span><ArrowUpRight size={22} /></div><Dices className="cinema-emblem" strokeWidth={.6} /><div><h3>Kura Çekimi</h3><p>Torbalar hazır. Ölüm grubu kimin?</p></div><span className="cinema-card-cta">KURAYA GİT <MoveUpRight size={15} /></span></Link>
        <Link prefetch={false} href={`${ACTIVE_SEASON.href}?sekme=eleme`} className="cinema-competition"><div className="cinema-card-top"><span>03 / KUPA</span><ArrowUpRight size={22} /></div><Trophy className="cinema-emblem" strokeWidth={.6} /><div><h3>Eleme Tablosu</h3><p>Çeyrek, yarı, final. Kupa bir tane.</p></div><span className="cinema-card-cta">EŞLEŞMELERİ GÖR <MoveUpRight size={15} /></span></Link>
      </div>
      <div className="cinema-inline-links"><Link prefetch={false} href="/gecenin-mvpsi">Gecenin MVP’si <ArrowUpRight size={15} /></Link></div>
    </section>

    <section className="cinema-chapter cinema-aftermath" id="mac-merkezi" data-cinema-chapter="2" aria-labelledby="aftermath-title">
      <div className="cinema-section-copy"><p className="cinema-kicker">03 / MAÇ MERKEZİ</p><h2 id="aftermath-title">Maç biter.<br /><span>Bahanesi bitmez.</span></h2><p className="cinema-lede">“Orada olduğumu nasıl biliyor?”<br />Tekrarını açalım, birlikte öğrenelim.</p></div>
      <div className="cinema-match-links">{[
        { href: '/sonmac', number: '01', title: 'Son maç', desc: 'Kim vurmuş, kim sadece info vermiş?' },
        { href: '/mac-sonuclari', number: '02', title: 'Maç arşivi', desc: 'Unutmak istediğin skor da burada.' },
        { href: '/mac-videolari', number: '03', title: 'Tekrar izle', desc: 'Lag mıydı, aim miydi? Kayıtlara bakalım.' },
        { href: '/gece-ortalama', number: '04', title: 'Gece Ortalaması', desc: 'Hangi gece kimin eli tutmuş?' },
      ].map(link => <Link prefetch={false} href={link.href} key={link.href}><span className="cinema-row-number">{link.number}</span><div><h3>{link.title}</h3><p>{link.desc}</p></div><ArrowUpRight size={28} strokeWidth={1} /></Link>)}</div>
      <span className="cinema-watermark" aria-hidden="true">GG.</span>
    </section>

    <section className="cinema-chapter cinema-legacy" id="istatistik" data-cinema-chapter="3" aria-labelledby="legacy-title">
      <div className="cinema-section-copy"><p className="cinema-kicker">04 / SKOR TABELASI YALAN SÖYLEMEZ</p><h2 id="legacy-title">Kim taşımış,<br /><span>kim yatmış?</span></h2><p className="cinema-lede">Rakamlar burada, bahaneler WhatsApp’ta.<br />Bir maçla övünmek yok; sezonun tamamına bakalım.</p></div>
      <div className="cinema-stats-links">{navigation[3].links.map(({ href, label, icon: Icon }, i) => <Link prefetch={false} href={href} key={href}><span className="cinema-stat-index">0{i + 1}</span><Icon size={20} strokeWidth={1.3} /><span>{label}</span><ArrowUpRight size={18} /></Link>)}</div>
      <div className="cinema-endnote"><span>MAÇ BİTER, BAHANESİ BİTMEZ.</span><a href="#kulup">Başa dön <ArrowUpRight size={16} /></a></div>
    </section>
  </div>;
}
