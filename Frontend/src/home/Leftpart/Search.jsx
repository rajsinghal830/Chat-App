import { FaSearch } from "react-icons/fa";

function Search({ value, onChange }) {
  return (
    <div className="px-3 py-3 sm:px-4">
      <label className="flex min-w-0 items-center gap-2 rounded-lg border border-gray-700 bg-slate-900 p-2.5 focus-within:border-blue-500 sm:p-3">
        <FaSearch className="shrink-0 text-gray-400" aria-hidden="true" />
        <input
          type="search"
          aria-label="Search users"
          className="min-w-0 grow bg-transparent text-gray-100 outline-none placeholder:text-gray-500"
          placeholder="Search users"
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
    </div>
  );
}

export default Search;
