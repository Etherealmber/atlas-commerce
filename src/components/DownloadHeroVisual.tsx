import ZoomScreenshot from './ZoomScreenshot';
import ThemeShot from './ThemeShot';
import { useThemedShot } from '../lib/useDocTheme';

/** Real web screenshots with fictional data (not native-client captures). */
export default function DownloadHeroVisual({ platform }: { platform: 'android' | 'desktop' }) {
  const homeShot = useThemedShot('/shots/phone-home-demo.webp');
  const productsShot = useThemedShot('/shots/phone-products-demo.webp');
  const captionId = `dl-hero-caption-${platform}`;
  return <>
  <figure className={`dl-ed-visual dl-ed-visual--${platform}`} aria-describedby={captionId}>
    <div className="dl-ed-visual-inner">
      {platform === 'android' ? <>
        <ZoomScreenshot label="Tableau de bord web mobile"><img src={homeShot} width="390" height="844" alt="Tableau de bord web mobile avec données fictives" /></ZoomScreenshot>
        <ZoomScreenshot label="Catalogue web mobile"><img src={productsShot} width="390" height="844" alt="Catalogue web mobile avec produits fictifs" /></ZoomScreenshot>
      </> : <>
        <ZoomScreenshot label="Tableau de bord web sur ordinateur" className="atlas-preview-desktop"><ThemeShot name="site-dashboard" alt="Tableau de bord web sur ordinateur avec données fictives" width={1280} height={800} eager /></ZoomScreenshot>
        <ZoomScreenshot label="Catalogue web mobile" className="atlas-preview-phone"><img src={productsShot} width="390" height="844" alt="Catalogue web mobile avec produits fictifs" /></ZoomScreenshot>
      </>}
    </div>
  </figure>
    <p id={captionId} className="dl-ed-visual-caption">{platform === 'android' ? 'Captures réelles de l’interface web mobile · données fictives' : 'Capture réelle de l’interface web · données fictives · l’application bureau reprend la même interface'}</p>
  </>;
}
