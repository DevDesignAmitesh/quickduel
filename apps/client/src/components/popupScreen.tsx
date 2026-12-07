import Image from "next/image";
import { GrayButton, GreenButton } from "./buttons";
import { MdOutlineMail } from "react-icons/md";
import { GreenInput } from "./inputs";
import { FaLock } from "react-icons/fa";
import { popupType } from "@/lib/types";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Validator } from "@repo/validators";
import { useAuth } from "@/providers/auth-provider";

const validator = Validator.getInstance();

interface PopupScreenProps {
  type: popupType;
  onClick: () => void;
  handleAuthState: (val: popupType) => void;
}

export const PopupScreen = ({
  type,
  onClick,
  handleAuthState,
}: PopupScreenProps) => {
  const router = useRouter();

  const { login, register } = useAuth();

  const [formdata, setFormdata] = useState({ email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleChange = (val: string, index: keyof typeof formdata) => {
    setError(null);
    setFormdata((prev) => ({
      ...prev,
      [index]: val,
    }));
  };

  const switchMode = (next: popupType) => {
    setError(null);
    handleAuthState(next);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const isLogin = type === "login-action";

    // Same zod rules as the server, so most mistakes never leave the browser.
    const schema = isLogin ? validator.schemas.auth.login : validator.schemas.auth.register;
    const result = validator.validate(schema, formdata);
    if (!result.success) {
      setError(result.message);
      return;
    }

    setSubmitting(true);
    try {
      if (isLogin) await login(result.data.email, result.data.password);
      else await register(result.data.email, result.data.password);
      router.push("/home");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={onClick}
      className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm flex justify-center items-center px-4"
    >
      {type === "play" && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md sm:max-w-lg
          rounded-3xl bg-neutral-800
          px-6 sm:px-10 py-8 sm:py-10"
        >
          <h1
            className="text-neutral-50 
            text-3xl sm:text-4xl md:text-5xl
            font-bebas font-bold uppercase text-center"
          >
            matiks on browser
          </h1>

          <p
            className="text-neutral-300 font-semibold 
            mt-4 text-xs sm:text-sm text-center font-nuni"
          >
            OUR BEST EXPERIENCE IS ON MOBILE
          </p>

          <div className="flex flex-col justify-center items-center gap-4 mt-8">
            <GreenButton
              label="GET STARTED"
              onClick={() => switchMode("signup-action")}
            />
            <GrayButton
              label="ALREADY HAVE AN ACCOUNT"
              onClick={() => switchMode("login-action")}
            />
          </div>
        </div>
      )}

      {type === "download" && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md sm:max-w-lg
          rounded-3xl bg-neutral-800
          px-6 sm:px-10 py-8 sm:py-10
          flex flex-col items-center gap-6"
        >
          <h1
            className="text-neutral-50 
            text-3xl sm:text-4xl md:text-5xl
            font-bebas font-bold uppercase text-center"
          >
            matiks on browser
          </h1>

          <Image
            src="/surprise-qr.png"
            alt="qr"
            width={200}
            height={200}
            className="w-40 sm:w-48 md:w-52 h-auto"
          />

          <p
            className="text-neutral-300 font-semibold 
            text-xs sm:text-sm text-center font-nuni uppercase"
          >
            Scan QR code with your phone camera
          </p>
        </div>
      )}

      {(type === "login-action" || type === "signup-action") && (
        <form
          onSubmit={handleSubmit}
          noValidate
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md sm:max-w-lg
          rounded-3xl bg-neutral-800
          px-6 sm:px-10 py-8 sm:py-10
          flex flex-col items-center gap-6"
        >
          <div className="flex flex-col justify-center items-center gap-4 w-full">
            <h1
              className="text-neutral-50 
            text-3xl sm:text-4xl md:text-5xl
            font-bebas font-bold uppercase text-center"
            >
              {type === "login-action" ? "login" : "create account"}
            </h1>
          </div>

          <div className="flex flex-col justify-center items-center gap-4 w-full">
            <GreenInput
              value={formdata.email}
              onChange={(e) => handleChange(e.target.value, "email")}
              placeholder="Email"
              type="email"
              disabled={submitting}
              icon={<MdOutlineMail fill="#B1FA63" size={20} />}
            />
            <GreenInput
              value={formdata.password}
              onChange={(e) => handleChange(e.target.value, "password")}
              placeholder={type === "signup-action" ? "Password (8+ characters)" : "Password"}
              type="password"
              focus={false}
              disabled={submitting}
              icon={<FaLock fill="#B1FA63" size={20} />}
            />
          </div>

          {error && (
            <p role="alert" className="font-nuni text-sm text-red-400 text-center">
              {error}
            </p>
          )}

          <GrayButton
            type="submit"
            disabled={submitting}
            label={submitting ? "Please wait..." : "Submit"}
          />

          <button
            type="button"
            onClick={() => switchMode(type === "login-action" ? "signup-action" : "login-action")}
            className="font-nuni text-xs text-neutral-400 hover:text-neutral-200 cursor-pointer"
          >
            {type === "login-action" ? "New here? Create an account" : "Already have an account? Login"}
          </button>
        </form>
      )}
    </div>
  );
};
