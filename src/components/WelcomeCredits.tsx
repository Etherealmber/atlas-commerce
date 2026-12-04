import { ArrowUpRight, Heart, Layers } from 'lucide-react';
import './welcome-credits.css';

const projects = [
  { name: 'Atlas Commerce', description: 'Application web', url: 'https://github.com/Etherealmber/atlas-commerce' },
  { name: 'Atlas Android', description: 'Application mobile', url: 'https://github.com/Etherealmber/atlas-commerce-android' },
  { name: 'Atlas Desktop', description: 'Application bureau', url: 'https://github.com/Etherealmber/atlas-commerce-desktop' },
];

export function WelcomeCredits() {
  return <section className="welcome-credits" aria-labelledby="welcome-credits-title">
    <div className="welcome-credits-heading"><span className="welcome-credits-icon"><Heart size={17} aria-hidden="true" /></span><div><h2 id="welcome-credits-title">Merci de faire partie de l’aventure</h2><p>Un grand merci à Etherealmber, à l’équipe et à Loxdpsy pour leur travail et leur soutien.</p></div></div>
    <div className="welcome-credits-projects" aria-label="Projets Atlas">{projects.map(project => <a href={project.url} key={project.name} target="_blank" rel="noopener noreferrer" className="welcome-credits-project"><span className="welcome-credits-project-icon"><Layers size={16} aria-hidden="true" /></span><span><strong>{project.name}</strong><small>{project.description}</small></span><ArrowUpRight size={15} aria-hidden="true" /></a>)}</div>
  </section>;
}
