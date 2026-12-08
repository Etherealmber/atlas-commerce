import { type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { motion } from 'motion/react';


/**
 * Keep route content visible immediately; overlays retain the mounted page.
 */
export default function PageTransition({ children }: { children: ReactNode; disabled?: boolean }) {
  const location = useLocation();
  return (
    <motion.div
      key={location.pathname}
      className="page-anim"
      data-path={location.pathname}
      initial={false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0 }}
    >
      {children}
    </motion.div>
  );
}
