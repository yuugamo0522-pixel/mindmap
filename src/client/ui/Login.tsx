import { motion } from "motion/react";
import { GoogleG, Mark } from "./icons";

export function Login({ shake, back }: { shake: number; back?: string }) {
  return (
    <motion.main
      className="login"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ pointerEvents: "none", opacity: 0, scale: 0.98 }}
      transition={{ duration: 0.4 }}
    >
      <motion.div
        className="login-orb glass"
        initial={{ scale: 0.6, opacity: 0, y: 20 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 180, damping: 18 }}
      >
        <motion.div animate={{ y: [0, -5, 0], rotate: [0, 2, 0] }} transition={{ repeat: Infinity, duration: 5, ease: "easeInOut" }}>
          <Mark size={84} />
        </motion.div>
      </motion.div>
      <motion.a
        key={shake}
        href={back ? `/api/auth/login?r=${encodeURIComponent(back)}` : "/api/auth/login"}
        className="google glass refract"
        aria-label="Googleでログイン"
        initial={{ opacity: 0, y: 18 }}
        animate={shake ? { opacity: 1, y: 0, x: [0, -10, 9, -6, 4, 0] } : { opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 260, damping: 22, delay: shake ? 0 : 0.18 }}
        whileTap={{ scale: 0.96 }}
      >
        <GoogleG size={20} />
        <span>Googleでログイン</span>
      </motion.a>
    </motion.main>
  );
}
